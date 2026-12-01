import type {
  FileObjectResponse,
  KnowledgeBaseResponse,
  PromptPresetResponse,
  SkillSummaryResponse,
  ToolResponse,
} from "@deeix/api-contract";
import { useEffect, useState } from "react";
import { composerRequest } from "./composer-api";
import type { ComposerModel } from "./composer-contract";
import { modelDisplayName } from "./composer-model";
import type { ComposerTrigger } from "./draft-selection";

type CommandKind = "model" | "file" | "knowledge" | "tool" | "skill" | "prompt";
type CommandData =
  | { kind: "model"; item: ComposerModel }
  | { kind: "file"; item: FileObjectResponse }
  | { kind: "knowledge"; item: KnowledgeBaseResponse }
  | { kind: "tool"; item: ToolResponse }
  | { kind: "skill"; item: SkillSummaryResponse }
  | { kind: "prompt"; item: PromptPresetResponse };
export type ComposerCommand = CommandData & { key: string; label: string; description: string };
export type CommandTab = CommandKind | "all";

export const commandLabels: Record<CommandTab, string> = {
  all: "全部", model: "模型", file: "文件", knowledge: "知识库", tool: "工具", skill: "技能", prompt: "提示词",
};

export function commandTabs(kind: ComposerTrigger["kind"], temporary: boolean, knowledgeEnabled: boolean): readonly CommandTab[] {
  if (kind === "/") return ["all", "skill", "prompt"];
  const tabs: CommandTab[] = ["all", "model"];
  if (!temporary) tabs.push("file");
  if (knowledgeEnabled) tabs.push("knowledge");
  tabs.push("tool");
  return tabs;
}

function toCommand(command: CommandData): ComposerCommand {
  switch (command.kind) {
    case "model": return { ...command, key: `model:${command.item.platformModelName}`, label: modelDisplayName(command.item), description: command.item.description || command.item.vendorName };
    case "file": return { ...command, key: `file:${command.item.fileID}`, label: command.item.fileName || "文件", description: command.item.detectedMIME };
    case "knowledge": return { ...command, key: `knowledge:${command.item.publicID}`, label: command.item.name, description: command.item.description };
    case "tool": return { ...command, key: `tool:${command.item.id}`, label: command.item.displayName || command.item.name, description: command.item.description || command.item.serverName };
    case "skill":
    case "prompt": return { ...command, key: `${command.kind}:${command.item.id}`, label: command.item.title, description: command.item.trigger ? `/${command.item.trigger.replace(/^\//, "")} · ${command.item.description}`.trimEnd().replace(/ ·$/, "") : command.item.description };
  }
}

function matched(command: ComposerCommand, query: string) {
  const keywords = `${command.label} ${command.description} ${command.key}`.toLowerCase();
  return keywords.includes(query);
}

interface ResultPage<T> { results?: T[]; total?: number }
interface CommandResults { items: ComposerCommand[]; more: boolean; failed: boolean }
const emptyResults: CommandResults = { items: [], more: false, failed: false };

async function requestCommands(
  kind: Exclude<CommandKind, "model">, query: string, page: number,
  origin: string, request: typeof fetch, signal: AbortSignal,
): Promise<CommandResults> {
  const search = new URLSearchParams({ page: String(page), page_size: "25" });
  if (query) search.set("q", query);
  const init = { signal };
  const list = async <T,>(path: string, map: (entry: T) => CommandData, accept?: (entry: T) => boolean) => {
    const response = await composerRequest<ResultPage<T>>(origin, request, `${path}?${search}`, init);
    const entries = response.results ?? [];
    return { items: entries.filter((entry) => !accept || accept(entry)).map(map).map(toCommand), more: page * 25 < (response.total ?? 0), failed: false };
  };
  switch (kind) {
    case "file":
      search.set("sort", "last_used");
      return list<FileObjectResponse>("/api/v1/files", (item) => ({ kind, item }));
    case "knowledge":
      search.set("enabled", "true");
      return list<KnowledgeBaseResponse>("/api/v1/knowledge-bases", (item) => ({ kind, item }), (item) => item.enabled && item.readyFileCount > 0);
    case "tool": {
      const response = await composerRequest<ResultPage<ToolResponse>>(origin, request, "/api/v1/mcp/tools", init);
      return { items: (response.results ?? []).map((item) => toCommand({ kind, item })).filter((item) => matched(item, query)), more: false, failed: false };
    }
    case "skill":
      search.set("enabled", "true");
      return list<SkillSummaryResponse>("/api/v1/skills", (item) => ({ kind, item }), (item) => item.enabled);
    case "prompt":
      search.set("enabled", "true");
      return list<PromptPresetResponse>("/api/v1/prompt-presets", (item) => ({ kind, item }), (item) => item.enabled);
  }
}

export function useComposerCommands(
  kind: ComposerTrigger["kind"] | undefined,
  query: string,
  tab: CommandTab,
  page: number,
  origin: string,
  accountKey: string,
  request: typeof fetch,
  temporary: boolean,
  knowledgeEnabled: boolean,
  models: ComposerModel[],
) {
  const key = JSON.stringify([origin, accountKey, kind, tab, query, knowledgeEnabled, temporary]);
  const [remote, setRemote] = useState<CommandResults & { key: string; page: number }>({ ...emptyResults, key: "", page: 0 });
  useEffect(() => {
    if (!kind || tab === "model") return;
    const kinds = commandTabs(kind, temporary, knowledgeEnabled).filter((candidate): candidate is Exclude<CommandKind, "model"> =>
      candidate !== "all" && candidate !== "model" && (tab === "all" || candidate === tab));
    if (!kinds.length) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const outcomes = await Promise.allSettled(kinds.map((candidate) => requestCommands(candidate, query, page, origin, request, controller.signal)));
      if (controller.signal.aborted) return;
      const results = outcomes.flatMap((outcome) => outcome.status === "fulfilled" ? [outcome.value] : []);
      setRemote((previous) => {
        const merged = new Map((page > 1 && previous.key === key ? previous.items : []).map((item) => [item.key, item]));
        for (const result of results) for (const item of result.items) merged.set(item.key, item);
        return { key, page, items: [...merged.values()], more: results.some((result) => result.more), failed: results.length < kinds.length };
      });
    }, query ? 170 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, kind, knowledgeEnabled, origin, page, query, request, tab, temporary]);
  const current = remote.key === key ? remote : emptyResults;
  const local = kind === "@" && (tab === "all" || tab === "model")
    ? models.map((item) => toCommand({ kind: "model", item })).filter((item) => matched(item, query)) : [];
  return { ...current, items: [...local, ...current.items], loading: Boolean(kind && tab !== "model" && (remote.key !== key || remote.page !== page)) };
}
