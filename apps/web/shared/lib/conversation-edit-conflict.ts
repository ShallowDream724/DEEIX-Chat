import { ApiError } from "@/shared/api/http-client";
import { isRecord } from "@/shared/lib/type-guards";

export function currentEditValue(error: unknown, field: "title" | "content"): string | undefined {
  const code = field === "title" ? "conversation.title_conflict" : "message.content_conflict";
  if (!(error instanceof ApiError) || error.status !== 409 || error.errorCode !== code || !isRecord(error.details)) return;
  const value = error.details[field === "title" ? "currentTitle" : "currentContent"];
  return typeof value === "string" ? value : undefined;
}
