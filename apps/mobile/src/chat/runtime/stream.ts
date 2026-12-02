import type { SendMessageResponse } from "@deeix/api-contract";
import { ChatStreamJSON } from "@deeix/core";
import { readUpstreamDebug, type UpstreamDebug } from "./upstream-debug.ts";

export type ChatStreamEvent = {
  seq?: number;
  type: string;
  delta?: string;
  replace?: boolean;
  contentMarkdown?: string;
  message?: string;
  roundID?: string;
  status?: number;
  errorCode?: string;
  requestId?: string;
  debug?: unknown;
  details?: unknown;
  data?: SendMessageResponse;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  reasoning_tokens?: number;
  index?: number;
  b64_json?: string;
  mime_type?: string;
  trace?: SendMessageResponse["assistantMessage"]["processTrace"];
};

export type ChatTerminalEvent = {
  result?: SendMessageResponse;
  error?: string;
  code?: string;
  requestID?: string;
  debug?: UpstreamDebug;
};

type ChatStreamOptions = {
  signal: AbortSignal;
  onEvent(event: ChatStreamEvent): void;
};

// EOF without a terminal event is a transport failure. The saved-chat caller
// can observe the existing run by ID without reissuing the POST.
export async function readChatStream(
  response: Response,
  options: ChatStreamOptions,
): Promise<ChatTerminalEvent> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("连接未返回生成数据。");
  const decoder = new TextDecoder();
  const documents = new ChatStreamJSON();
  const cancelReader = () => { void reader.cancel().catch(() => undefined); };
  options.signal.addEventListener("abort", cancelReader, { once: true });
  try {
    while (!options.signal.aborted) {
      const { done, value } = await reader.read();
      const chunk = decoder.decode(value, { stream: !done });
      for (const document of documents.push(chunk)) {
        if (options.signal.aborted) break;
        const event = JSON.parse(document) as ChatStreamEvent;
        if (typeof event.type !== "string") throw new Error("生成数据格式有误。");
        options.onEvent(event);
        if (event.type === "completed" && event.data) return { result: event.data };
        if (event.type === "error" || event.type === "moderation_blocked") {
          return {
            result: event.data,
            error: event.message || (event.type === "error" ? "生成中断。" : "内容已被审核拦截。"),
            code: event.errorCode,
            requestID: event.requestId,
            debug: event.type === "error" ? readUpstreamDebug(event.debug) ?? readUpstreamDebug(event.details) : undefined,
          };
        }
      }
      if (done) break;
    }
    if (options.signal.aborted) throw options.signal.reason ?? new Error("请求已取消。");
    throw new Error("生成连接中断。");
  } finally {
    options.signal.removeEventListener("abort", cancelReader);
    cancelReader();
  }
}
