"use client";

import * as React from "react";

import { Check, Code2, Copy, Globe, Image as ImageIcon, Search, Terminal, Wrench } from "lucide-react";

import { AgentTraceStep } from "@/features/chat/components/message/message-agent-trace-step";
import { MessageToolResultDialog } from "@/features/chat/components/message/message-tool-result-dialog";
import { ToolPageLink, ToolSearchSiteIcons, ToolSearchSites } from "@/features/chat/components/message/message-tool-search-sites";
import { useChatToolCallDetail } from "@/features/chat/hooks/use-chat-tool-call-detail";
import { Spinner } from "@/components/ui/spinner";
import { useCopyAction } from "@/shared/components/copy-action";
import { useAutoExpandDisclosure } from "@/shared/hooks/use-auto-expand-disclosure";
import { useChatElapsedDurationMS } from "@/features/chat/hooks/use-chat-elapsed-duration";
import type { ChatTraceBlock } from "@/features/chat/types/messages";
import type { ProcessTraceLabels } from "@/features/chat/hooks/use-chat-trace-labels";
import { cn } from "@/lib/utils";
import { formatDurationMS } from "@/features/chat/model/duration";
import type { TraceDisplayEvent } from "@/features/chat/model/message-process-trace";
import { StreamdownRender } from "@/shared/components/markdown/streamdown-render";
import {
  collectToolImageSources,
  collectToolNarrativeText,
  collectToolSearchQueries,
  collectToolSearchSources,
  collectToolStrings,
  countToolPayloadItems,
  defaultToolSoftWrap,
  formatToolPayload,
  isToolPayloadRecord,
  isChat01ToolInput,
  normalizeHTTPLink,
  parseToolPayload,
  parseToolTraceCalls,
  prepareToolArguments,
  readToolPayloadNumber,
  readToolPayloadString,
  toolPresentationInput,
  toolTraceCallID,
  toolTraceCategory,
  toolTraceInput,
  toolTraceOutput,
  toolTraceSearchSites,
  toolSearchIconSites,
  type ToolTraceCall,
  type ToolResultCategory,
  type ToolSearchSite,
} from "@/features/chat/model/tool-result-presentation";

function normalizeToolTraceStatus(status: string | undefined): string {
  return status?.trim().toLowerCase() || "";
}

function isToolTraceStatusActive(status: string | undefined): boolean {
  return ["requested", "streaming", "queued", "in_progress", "searching"].includes(
    normalizeToolTraceStatus(status),
  );
}

function isToolTraceStatusFailed(status: string | undefined): boolean {
  return ["error", "failed"].includes(normalizeToolTraceStatus(status));
}

function toolStatusLabel(status: string | undefined, labels: ProcessTraceLabels, chat01 = false): string {
  switch (normalizeToolTraceStatus(status)) {
    case "requested":
    case "streaming":
    case "queued":
    case "in_progress":
    case "searching":
      return labels.tool.status.calling;
    case "success":
    case "completed":
      return labels.tool.status.completed;
    case "reused":
      return labels.tool.status.reused;
    case "error":
    case "failed":
      return labels.tool.status.failed;
    case "incomplete":
      return chat01 ? labels.tool.status.incomplete : status?.trim() || "";
    default:
      return status?.trim() || "";
  }
}

function toolTraceCallLabel(call: ToolTraceCall, category: ToolResultCategory, labels: ProcessTraceLabels): string {
  switch (category) {
    case "web_search":
      return labels.tool.names.webSearch;
    case "web_read":
      return labels.tool.names.webRead;
    case "code_execution":
      return labels.tool.names.codeInterpreter;
    case "image_generation":
      return labels.tool.names.imageGeneration;
    case "shell":
      return labels.tool.names.shell;
    default:
      if (isChat01Call(call) && [call.name, call.type].includes("chat01_activity")) return labels.tool.names.activity;
      return call.display_name?.trim() || call.name?.trim() || call.type?.trim() || labels.tool.names.generic;
  }
}

function toolTraceCallDetail(call: ToolTraceCall, labels: ProcessTraceLabels): { detail: string; failed: boolean } {
  const failed = isToolTraceStatusFailed(call.status);
  const inputPayload = toolPresentationInput(toolInputPayload(call), toolTraceCallID(call));
  const input = isChat01Call(call)
    ? typeof inputPayload === "string" ? inputPayload : inputPayload ? JSON.stringify(inputPayload, null, 2) : ""
    : formatToolPayload(call.input_detail) || formatToolPayload(call.input_preview) || formatToolPayload(call.input);
  const output = failed
    ? formatToolPayload(call.error)
    : formatToolPayload(call.output_detail) || formatToolPayload(call.output) || formatToolPayload(call.output_text) || formatToolPayload(call.output_preview);
  const parts = [toolStatusLabel(call.status, labels, isChat01Call(call))].filter(Boolean);

  if (input) {
    parts.push(`${labels.tool.detail.request}\n${input}`);
  }
  if (output) {
    parts.push(`${failed ? labels.tool.detail.error : labels.tool.detail.response}\n${output}`);
  }

  return { detail: parts.join("\n"), failed };
}

function ToolPre({ children, labels, failed, kind }: { children: string; labels?: ProcessTraceLabels; failed?: boolean; kind?: string }) {
  const [wrapOverride, setWrapOverride] = React.useState<boolean>();
  const [full, setFull] = React.useState(false);
  if (!children.trim()) return null;
  const wrap = wrapOverride ?? defaultToolSoftWrap(children, kind);
  const lines = children.split("\n", 11);
  const lengthy = lines.length > 10 || children.length > 2400;
  const text = labels && !full && lengthy ? `${lines.slice(0, 10).join("\n").slice(0, 2400)}…` : children;
  return (
    <div className="group/tool-arg-row min-w-0">
      {labels ? <div className="flex min-h-5 items-center justify-end gap-1.5 text-[11px] text-muted-foreground">
        <button type="button" className="px-1 hover:text-foreground" onClick={() => setWrapOverride(!wrap)}>
          {wrap ? labels.tool.detail.unwrap : labels.tool.detail.wrap}
        </button>
        <ToolArgumentCopyButton value={children} labels={labels} />
      </div> : null}
      <pre
      className={cn(
        "max-w-full overflow-x-auto rounded-md bg-background/48 px-2.5 py-1.5 font-mono text-[11px] leading-5 text-muted-foreground/88",
        wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre",
        failed && "bg-destructive/5 text-destructive/85",
      )}
    >
      {text}
      </pre>
      {labels && lengthy ? <button type="button" aria-expanded={full} className="py-1 text-[11px] text-muted-foreground hover:text-foreground"
        onClick={() => setFull(!full)}>{full ? labels.tool.detail.collapseText : labels.tool.detail.expandText}</button> : null}
    </div>
  );
}

function safeURLHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function normalizeToolLink(value: string): string {
  const url = value.trim();
  if (url.startsWith("/")) return url;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? url : "";
  } catch {
    return "";
  }
}

function ToolReadableText({ children }: { children: string }) {
  const markdown = children.trim();
  if (!markdown) return null;
  return (
    <div className="max-h-40 overflow-auto pr-1 text-[12px] leading-5 text-muted-foreground/82">
      <StreamdownRender
        content={markdown}
        variant="thinking"
        className="[&_ol]:my-0.5 [&_ul]:my-0.5 [&_li]:pl-0 [&_li]:leading-5"
      />
    </div>
  );
}

function ToolArtifactLinks({ urls, labels }: { urls: string[]; labels: ProcessTraceLabels }) {
  const unique = Array.from(new Set(urls.map(normalizeToolLink).filter(Boolean))).slice(0, 8);
  if (unique.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {unique.map((url, index) => (
        <a
          key={`${url}-${index}`}
          href={url}
          target="_blank"
          rel="noreferrer"
          className="max-w-[220px] truncate rounded-full bg-background/55 px-2 py-0.5 text-[11px] font-medium text-muted-foreground/78 transition-colors hover:text-foreground"
          title={url}
        >
          {safeURLHostname(url) || labels.tool.detail.sourceFallback(index + 1)}
        </a>
      ))}
    </div>
  );
}

function ToolPreviewImage({ src, alt }: { src: string; alt: string }) {
  return <img src={src} alt={alt} loading="lazy" decoding="async" className="aspect-square w-full object-cover transition-opacity group-hover/image:opacity-90" />;
}

function ToolImageGrid({ urls, labels }: { urls: string[]; labels: ProcessTraceLabels }) {
  const unique = Array.from(new Set(urls.map((item) => item.trim()).filter(Boolean))).slice(0, 4);
  if (unique.length === 0) return null;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fit,minmax(120px,180px))]">
      {unique.map((url, index) => (
        <a
          key={`${url}-${index}`}
          href={url}
          target="_blank"
          rel="noreferrer"
          className="group/image relative block aspect-square overflow-hidden rounded-md border border-border/40 bg-muted/20"
          title={url}
        >
          <ToolPreviewImage src={url} alt={labels.tool.detail.generatedImageAlt(index + 1)} />
        </a>
      ))}
    </div>
  );
}

function toolInputPayload(call: ToolTraceCall): unknown {
  return parseToolPayload(call.input_detail) ?? parseToolPayload(call.input_preview) ?? parseToolPayload(call.input);
}

function isChat01Call(call: ToolTraceCall): boolean {
  return isChat01ToolInput(toolInputPayload(call), toolTraceCallID(call));
}

function toolInputValue(call: ToolTraceCall): string {
  return call.input_detail?.trim() || call.input_preview?.trim() || call.input?.trim() || "";
}

function toolOutputPayload(call: ToolTraceCall): unknown {
  return parseToolPayload(call.output_detail) ?? parseToolPayload(call.output) ?? parseToolPayload(call.output_text) ?? parseToolPayload(call.output_preview);
}

function toolSearchNarrative(call: ToolTraceCall): string {
  const text = toolDisplayText(call);
  return text && collectToolSearchSources(text).length === 0 ? text : "";
}

function toolOutputText(call: ToolTraceCall, keys: string[]): string {
  const output = toolOutputPayload(call);
  return collectToolStrings(output, keys, true)[0] || "";
}

function hasToolArguments(call: ToolTraceCall): boolean {
  const input = toolPresentationInput(toolInputPayload(call), toolTraceCallID(call));
  return isToolPayloadRecord(input) ? Object.keys(input).length > 0 : Boolean(readToolPayloadString(input));
}

function toolDisplayText(call: ToolTraceCall): string {
  const presentation = call.output_presentation;
  if (isToolPayloadRecord(presentation)) {
    const text = readToolPayloadString(presentation.text);
    if (text) return text;
  }
  return readToolPayloadString(parseToolPayload(call.output_preview));
}

function toolSearchSummary(output: unknown, sites: number, sources: number, labels: ProcessTraceLabels): string {
  const supports = countToolPayloadItems(output, ["groundingSupports", "support_count"]);
  const parts = [];
  if (sites > 0) parts.push(labels.tool.detail.siteCount(sites));
  if (sources > 0) parts.push(labels.tool.detail.sourceCount(sources));
  if (supports > 0) parts.push(labels.tool.detail.groundingSupportCount(supports));
  return parts.join(" · ");
}

export type ToolChainStep = {
  key: string;
  traceSeq?: number;
  label: string;
  detail: string;
  failed: boolean;
  startedAt?: string;
  latencyMS?: number;
  toolCallID?: string;
  toolType?: string;
  toolName?: string;
  toolInput?: string;
  toolStatus?: string;
  toolCategory?: ToolResultCategory;
  toolCall?: ToolTraceCall;
};

function toolTraceCallKey(call: ToolTraceCall): string {
  const callID = toolTraceCallID(call);
  if (callID) {
    return `id:${callID}`;
  }

  const toolKind = [call.type, call.name]
    .map((value) => value?.trim().toLowerCase() || "")
    .join(":");
  const input = call.input_preview?.trim() || call.input?.trim() || call.input_detail?.trim() || "";
  const boundedInput = input.slice(0, 256);
  const inputSize = call.input_size ?? input.length;
  return boundedInput
    ? `kind:${toolKind}:input:${inputSize}:${boundedInput}`
    : `kind:${toolKind}`;
}

function toolTraceFallbackKey(
  source: Pick<ChatTraceBlock, "roundID" | "parentEventID" | "title">,
): string {
  const scope = source.roundID?.trim()
    || source.parentEventID?.trim()
    || source.title?.trim().toLowerCase()
    || "generic";
  return `fallback:${scope}`;
}

function toolTraceStatusRank(status: string | undefined): number {
  switch (normalizeToolTraceStatus(status)) {
    case "error":
    case "failed":
      return 4;
    case "success":
    case "completed":
    case "reused":
      return 3;
    case "requested":
    case "streaming":
    case "queued":
    case "in_progress":
    case "searching":
      return 2;
    default:
      return 1;
  }
}

function sameToolChainCall(left: ToolChainStep, right: ToolChainStep): boolean {
  if (left.key === right.key) return true;
  if (left.toolCallID && right.toolCallID) return left.toolCallID === right.toolCallID;
  const leftName = left.toolName?.trim() || "";
  const rightName = right.toolName?.trim() || "";
  const leftType = left.toolType?.trim() || "";
  const rightType = right.toolType?.trim() || "";
  const sameKind = leftName && rightName ? leftName === rightName : Boolean(leftType && rightType && leftType === rightType);
  if (!sameKind) return false;
  const leftInput = left.toolInput?.trim() || "";
  const rightInput = right.toolInput?.trim() || "";
  if (leftInput && rightInput) return leftInput === rightInput;

  const leftDetail = left.detail.trim();
  const rightDetail = right.detail.trim();
  return Boolean(leftDetail && rightDetail && leftDetail === rightDetail);
}

function dedupeToolChainSteps(steps: ToolChainStep[]): ToolChainStep[] {
  const result: ToolChainStep[] = [];
  for (const step of steps) {
    const existingIndex = result.findIndex((item) => sameToolChainCall(item, step));
    if (existingIndex < 0) {
      result.push(step);
      continue;
    }
    const current = result[existingIndex];
    const nextRank = toolTraceStatusRank(step.toolStatus);
    const currentRank = toolTraceStatusRank(current.toolStatus);
    if (nextRank > currentRank || (nextRank === currentRank && step.detail.length >= current.detail.length)) {
      result[existingIndex] = { ...step, key: current.key, traceSeq: current.traceSeq ?? step.traceSeq };
    }
  }
  return result;
}

export function buildToolGroupSteps(
  toolEvents: TraceDisplayEvent[],
  toolBlock: ChatTraceBlock | undefined,
  labels: ProcessTraceLabels,
): ToolChainStep[] {
  return dedupeToolChainSteps([
    ...buildToolChainSteps(toolEvents, labels),
    ...buildToolChainStepsFromBlock(toolBlock, labels),
  ]);
}

export function buildToolChainSteps(events: TraceDisplayEvent[], labels: ProcessTraceLabels): ToolChainStep[] {
  return events.flatMap<ToolChainStep>((item) => {
    const event = item.event;
    if (item.kind !== "tool") {
      return [];
    }

    const calls = parseToolTraceCalls(event.payloadJson);
    if (calls.length === 0) {
      return [
        {
          key: toolTraceFallbackKey(event),
          traceSeq: event.seq,
          label: labels.tool.names.generic,
          detail: event.contentMarkdown?.trim() || event.summary?.trim() || event.title?.trim() || "",
          failed: isToolTraceStatusFailed(event.status),
          startedAt: event.startedAt,
          toolStatus: event.status?.trim(),
        },
      ];
    }

    return calls.map((call) => {
      const category = toolTraceCategory(call);
      const label = toolTraceCallLabel(call, category, labels);
      const { detail, failed } = toolTraceCallDetail(call, labels);
      return {
        key: toolTraceCallKey(call),
        traceSeq: event.seq,
        label,
        detail,
        failed,
        startedAt: event.startedAt,
        latencyMS: call.latency_ms,
        toolCallID: toolTraceCallID(call),
        toolType: call.type?.trim(),
        toolName: call.name?.trim(),
        toolInput: toolInputValue(call),
        toolStatus: call.status?.trim() || event.status?.trim(),
        toolCategory: category,
        toolCall: call,
      };
    });
  });
}

function buildToolChainStepsFromBlock(block: ChatTraceBlock | undefined, labels: ProcessTraceLabels): ToolChainStep[] {
  if (!block) {
    return [];
  }
  const calls = parseToolTraceCalls(block.payloadJson);
  if (calls.length === 0) {
    const detail = block.contentMarkdown?.trim() || block.summary?.trim() || block.title?.trim() || "";
    if (!detail) return [];
    return [
      {
        key: toolTraceFallbackKey(block),
        label: labels.tool.names.generic,
        detail,
        failed: isToolTraceStatusFailed(block.status),
        startedAt: block.startedAt,
        toolStatus: block.status?.trim(),
      },
    ];
  }
  return calls.map((call) => {
    const category = toolTraceCategory(call);
    const label = toolTraceCallLabel(call, category, labels);
    const { detail, failed } = toolTraceCallDetail(call, labels);
    return {
      key: toolTraceCallKey(call),
      label,
      detail,
      failed,
      startedAt: block.startedAt,
      latencyMS: call.latency_ms,
      toolCallID: toolTraceCallID(call),
      toolType: call.type?.trim(),
      toolName: call.name?.trim(),
      toolInput: toolInputValue(call),
      toolStatus: call.status?.trim() || block.status?.trim(),
      toolCategory: category,
      toolCall: call,
    };
  });
}

export function isToolChainStepActive(step: ToolChainStep): boolean {
  return isToolTraceStatusActive(step.toolCall?.status) || isToolTraceStatusActive(step.toolStatus);
}

function isToolStepDone(step: ToolChainStep): boolean {
  const status = normalizeToolTraceStatus(step.toolCall?.status || step.toolStatus);
  return status === "success" || status === "completed" || status === "reused";
}

function ToolStepStatusIcon({ step, active }: { step: ToolChainStep; active: boolean }) {
  const Icon = { web_search: Search, web_read: Globe, code_execution: Code2, shell: Terminal, image_generation: ImageIcon, generic: Wrench }[step.toolCategory ?? "generic"];
  return (
    <Icon
      className={cn(
        "size-3 text-muted-foreground/68",
        active && "text-foreground/78",
        step.failed && "text-destructive",
      )}
    />
  );
}

function ToolArgumentCopyButton({ value, labels }: { value: string; labels: ProcessTraceLabels }) {
  const { copy, isCopied } = useCopyAction({
    messages: { copied: labels.tool.detail.copied, failed: labels.tool.detail.copyFailed },
  });
  const done = isCopied(value);
  return (
    <button
      type="button"
      title={labels.tool.detail.copy}
      aria-label={labels.tool.detail.copy}
      className={cn(
        "shrink-0 rounded p-1 text-muted-foreground/50 transition-colors hover:bg-muted/50 hover:text-foreground",
        "opacity-70 focus-visible:opacity-100 group-hover/tool-arg-row:opacity-100",
      )}
      onClick={(event) => {
        event.stopPropagation();
        void copy(value, { key: value });
      }}
    >
      {done ? <Check className="size-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="size-3" />}
    </button>
  );
}

function ToolArgumentsCard({ call, labels, category }: { call: ToolTraceCall; labels: ProcessTraceLabels; category: ToolResultCategory }) {
  const input = toolPresentationInput(toolInputPayload(call), toolTraceCallID(call));
  if (category === "web_search") {
    const queries = collectToolSearchQueries(input, toolOutputPayload(call));
    if (queries.length) return <div className="space-y-1 text-[12px] text-muted-foreground">
      <p className="text-[11px] font-medium">{labels.tool.detail.queries}</p>
      <ul className="space-y-0.5">{queries.map((query) => <li key={query} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{query}</li>)}</ul>
    </div>;
  }
  if (category === "web_read") {
    const urls = [...new Set(collectToolStrings(input, ["url", "uri", "link", "href"]).map(normalizeHTTPLink).filter(Boolean))];
    if (urls.length) return <div className="space-y-0.5">{urls.map((url) => <ToolPageLink key={url} url={url} title={new URL(url).hostname + new URL(url).pathname} />)}</div>;
  }
  if (category === "image_generation") {
    const prompts = collectToolStrings(input, ["prompt", "input", "text"], true);
    const models = collectToolStrings(input, ["model", "model_name", "model_id", "target_model"]);
    if (prompts.length || models.length) return <div className="space-y-1 text-[12px] text-muted-foreground">
      {models.length ? <p>{labels.tool.detail.targetModel} · {models.join(" · ")}</p> : null}
      {prompts.length ? <div><p>{labels.tool.detail.prompt}</p><ToolPre labels={labels}>{prompts.join("\n\n")}</ToolPre></div> : null}
    </div>;
  }
  if (category === "generic" && !isChat01Call(call) && toolTraceInput(call)) {
    return <div role="group" aria-label={labels.tool.detail.argumentsTitle}>
      <p className="text-[11px] text-muted-foreground">{labels.tool.detail.request}</p>
      <ToolPre labels={labels}>{toolTraceInput(call)}</ToolPre>
    </div>;
  }
  const { raw, arguments: argumentsList } = prepareToolArguments(input);
  if (raw) {
    if (isChat01Call(call) && [call.name, call.type].includes("chat01_activity")) {
      return <div className="pb-1 pt-1"><ToolReadableText>{raw}</ToolReadableText></div>;
    }
    return <div className="pb-1 pt-1" role="group" aria-label={labels.tool.detail.argumentsTitle}><ToolPre labels={labels}>{raw}</ToolPre></div>;
  }
  if (argumentsList.length === 0) return null;
  const compactArguments = argumentsList.filter((argument) => argument.compact);
  const expandedArguments = argumentsList.filter((argument) => !argument.compact);

  return (
    <div className="space-y-1.5 pb-1 pt-1" role="group" aria-label={labels.tool.detail.argumentsTitle}>
      {compactArguments.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {compactArguments.map(({ key, text }) => (
            <div
              key={key}
              className="group/tool-arg-row inline-flex min-w-0 max-w-full items-center gap-1 rounded bg-muted/30 px-1.5 py-0.5 leading-4"
            >
              <code className="shrink-0 font-mono text-[10px] text-muted-foreground/58">{key}</code>
              <span className="max-w-48 truncate text-[11px] text-foreground/72" title={text}>{text}</span>
              <ToolArgumentCopyButton value={`${key}: ${text}`} labels={labels} />
            </div>
          ))}
        </div>
      ) : null}
      {expandedArguments.length > 0 ? (
        <div className="space-y-1.5">
          {expandedArguments.map(({ key, text }) => (
            <div key={key} className="group/tool-arg-row min-w-0">
              <div className="flex min-h-5 items-center gap-1">
                <code className="min-w-0 truncate font-mono text-[11px] text-muted-foreground/58">{key}</code>
                <ToolArgumentCopyButton value={`${key}: ${text}`} labels={labels} />
              </div>
              <ToolPre labels={labels} kind={key}>{typeof input === "object" && isToolPayloadRecord(input) && typeof input[key] === "string" ? input[key] : text}</ToolPre>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ToolResultCard({
  call,
  category,
  labels,
  divided,
  readyIcons,
}: {
  call: ToolTraceCall;
  category: ToolResultCategory;
  labels: ProcessTraceLabels;
  divided: boolean;
  readyIcons: string[];
}) {
  const failedStatus = isToolTraceStatusFailed(call.status);
  const output = toolOutputPayload(call);
  let content: React.ReactNode = null;
  let meta = "";

  if (category === "web_search") {
    const sites = toolTraceSearchSites(call);
    const narrative = toolSearchNarrative(call);
    meta = toolSearchSummary(output, sites.length, sites.reduce((count, site) => count + site.sources.length, 0), labels);
    if (sites.length > 0 || narrative) {
      content = (
        <>
          {!sites.length && narrative ? <ToolReadableText>{narrative}</ToolReadableText> : null}
          <ToolSearchSites sites={sites} labels={labels} readyIcons={readyIcons} />
        </>
      );
    }
  } else if (category === "web_read") {
    const text = collectToolNarrativeText(output) || collectToolStrings(output, ["markdown", "content", "text", "body", "page_content"], true).join("\n\n")
      || readToolPayloadString(output) || toolDisplayText(call);
    meta = labels.tool.detail.pageContent;
    if (text) content = <ToolPre labels={labels}>{text}</ToolPre>;
  } else if (category === "code_execution") {
    const logs = collectToolStrings(output, ["logs", "stdout", "text", "output"], true).join("\n\n");
    const stderr = collectToolStrings(output, ["stderr"], true).join("\n\n");
    const artifactURLs = collectToolStrings(output, ["url", "uri", "image_url"]);
    if (logs || stderr || artifactURLs.length > 0) {
      content = (
        <>
          {logs ? <ToolPre labels={labels}>{logs}</ToolPre> : null}
          {stderr ? <ToolPre labels={labels} failed>{stderr}</ToolPre> : null}
          {artifactURLs.length > 0 ? <ToolArtifactLinks urls={artifactURLs} labels={labels} /> : null}
        </>
      );
    } else {
      const text = toolDisplayText(call);
      content = text ? <ToolPre labels={labels}>{text}</ToolPre> : null;
    }
  } else if (category === "image_generation") {
    const urls = collectToolImageSources(output);
    if (urls.length > 0) {
      content = <ToolImageGrid urls={urls} labels={labels} />;
    } else {
      const text = toolDisplayText(call);
      content = text ? <ToolPre labels={labels}>{text}</ToolPre> : null;
    }
  } else if (category === "shell") {
    const stdout = toolOutputText(call, ["stdout", "output"]) || (typeof output === "string" ? output : "");
    const stderr = toolOutputText(call, ["stderr", "error"]);
    const exitCode = isToolPayloadRecord(output)
      ? readToolPayloadNumber(output.exit_code) ?? readToolPayloadNumber(output.code)
      : null;
    if (stdout || stderr || exitCode !== null) {
      content = (
        <>
          {stdout ? <ToolPre labels={labels}>{stdout}</ToolPre> : null}
          {stderr ? <ToolPre labels={labels} failed>{stderr}</ToolPre> : null}
          {exitCode !== null ? <div className="text-[11px] text-muted-foreground/62">{labels.tool.detail.exitCode(exitCode)}</div> : null}
        </>
      );
    } else {
      const text = toolDisplayText(call);
      content = text ? <ToolPre labels={labels}>{text}</ToolPre> : null;
    }
  } else {
    const text = toolTraceOutput(call) || toolDisplayText(call);
    if (text) {
      content = isChat01Call(call) ? <ToolReadableText>{text}</ToolReadableText> : <ToolPre labels={labels}>{text}</ToolPre>;
    }
  }

  if (call.error) content = <>{content}<ToolPre labels={labels} failed={failedStatus}>{call.error}</ToolPre></>;
  if (!content) {
    return null;
  }
  const showHeading = category !== "generic" || Boolean(meta);
  return (
    <div className={cn("pb-1 pt-1", divided && "mt-1.5 pt-1.5")}>
      {showHeading ? (
        <div className="mb-1 flex items-center gap-1.5 text-[11px] leading-4 text-muted-foreground/58">
          <span className="font-medium">{labels.tool.detail.resultTitle}</span>
          {meta ? <span>· {meta}</span> : null}
        </div>
      ) : null}
      <div className="space-y-2 text-muted-foreground/84">{content}</div>
    </div>
  );
}

function ToolCallDetailCard({
  step,
  labels,
  runID,
  allowFullResult,
  open,
  readyIcons,
  onDiscoveredSites,
}: {
  step: ToolChainStep;
  labels: ProcessTraceLabels;
  runID?: string;
  allowFullResult: boolean;
  open: boolean;
  readyIcons: string[];
  onDiscoveredSites: (sites: ToolSearchSite[]) => void;
}) {
  const preview = step.toolCall;
  const toolName = step.label;
  const toolCallID = preview ? toolTraceCallID(preview) : "";
  const detailRunID = preview?.detail_run_id?.trim() || runID?.trim() || "";
  const canViewFullResult = Boolean(allowFullResult && detailRunID && toolCallID);
  const category = step.toolCategory ?? "generic";
  const loadInline = open && canViewFullResult;
  const { detail, loading, loadFailed, retry } = useChatToolCallDetail({ open: loadInline, runID: detailRunID, toolCallID });
  React.useEffect(() => {
    if (category === "web_search" && preview && detail?.outputJSON) {
      onDiscoveredSites(toolSearchIconSites(toolTraceSearchSites(preview, detail.outputJSON)));
    }
  }, [category, preview, detail, onDiscoveredSites]);
  const call = preview && detail ? {
    ...preview, input_detail: detail.inputJSON || preview.input_detail,
    output_detail: detail.outputJSON || preview.output_detail, error: detail.errorJSON || preview.error,
  } : preview;
  const hasArguments = Boolean(call && hasToolArguments(call));
  return (
    <div className="w-full max-w-[48rem]">
      {canViewFullResult ? <div className="flex min-h-6 min-w-0 justify-end gap-2 px-0.5">
          <MessageToolResultDialog
            toolName={toolName}
            detail={detail}
            loading={loading}
            loadFailed={loadFailed}
            retry={retry}
          />
      </div> : null}
      <div className="min-w-0 px-0.5">
        {call ? (
          <>
            <ToolArgumentsCard call={call} labels={labels} category={category} />
            <ToolResultCard
              call={call}
              category={category}
              labels={labels}
              divided={hasArguments}
              readyIcons={readyIcons}
            />
          </>
        ) : step.detail ? (
          <div className="whitespace-pre-wrap break-words py-1 text-[12px] leading-5 text-muted-foreground/84">{step.detail}</div>
        ) : null}
        {loading ? <div role="status" className="flex items-center gap-1.5 py-1 text-[11px] text-muted-foreground"><Spinner className="size-3" />{labels.run.detailLoading}</div> : null}
        {loadFailed ? <div className="flex items-center gap-2 py-1 text-[11px] text-destructive">
          {labels.run.detailFailed}<button type="button" className="text-muted-foreground hover:text-foreground" onClick={retry}>{labels.run.detailRetry}</button>
        </div> : null}
      </div>
    </div>
  );
}

export function AgentToolStepRow({
  step,
  labels,
  autoExpand,
  messageStreaming,
  runID,
  allowFullResult = false,
}: {
  step: ToolChainStep;
  labels: ProcessTraceLabels;
  autoExpand: boolean;
  messageStreaming: boolean;
  runID?: string;
  allowFullResult?: boolean;
}) {
  // A finished reply can still carry a step whose last saved status is "calling" (its final
  // write was lost); counting from startedAt would then show days. Only a live reply runs.
  const reportedActive = isToolChainStepActive(step);
  const active = messageStreaming && reportedActive;
  const [readyIcons, setReadyIcons] = React.useState<string[]>([]);
  const [discoveredSites, setDiscoveredSites] = React.useState<ToolSearchSite[]>([]);
  const { open, onOpenChange } = useAutoExpandDisclosure({ active, autoExpand });
  const failed = step.failed;
  const names = { web_search: "webSearch", web_read: "webRead", code_execution: "codeInterpreter", image_generation: "imageGeneration", shell: "shell" } as const;
  const categoryName = step.toolCategory && step.toolCategory !== "generic" ? names[step.toolCategory] : undefined;
  const done = isToolStepDone(step);
  const title = categoryName && (active || done) ? labels.tool.progress(categoryName, active ? "active" : "done") : step.label;
  const statusText = done || (reportedActive && (!active || categoryName))
    ? ""
    : toolStatusLabel(step.toolCall?.status ?? step.toolStatus, labels, Boolean(step.toolCall && isChat01Call(step.toolCall)));
  const expandable = Boolean(step.toolCall || step.detail);
  const liveDurationMS = useChatElapsedDurationMS(active, step.startedAt);
  const durationText = formatDurationMS(active ? liveDurationMS : step.latencyMS);
  const sites = React.useMemo(() => step.toolCall && step.toolCategory === "web_search" ? toolSearchIconSites(toolTraceSearchSites(step.toolCall), discoveredSites) : [], [discoveredSites, step.toolCall, step.toolCategory]);

  return (
    <li className="group/agent-trace-step">
      <AgentTraceStep
        icon={<ToolStepStatusIcon step={step} active={active} />}
        title={title}
        adornment={sites.length ? <ToolSearchSiteIcons sites={sites} onLoad={(url) => setReadyIcons((current) => current.includes(url) ? current : [...current, url])} /> : undefined}
        status={statusText || undefined}
        duration={durationText}
        open={open}
        expandable={expandable}
        failed={failed}
        loading={active}
        onOpenChange={onOpenChange}
      >
        <ToolCallDetailCard
          step={step}
          labels={labels}
          runID={runID}
          allowFullResult={allowFullResult && !messageStreaming}
          open={open}
          readyIcons={readyIcons}
          onDiscoveredSites={setDiscoveredSites}
        />
      </AgentTraceStep>
    </li>
  );
}
