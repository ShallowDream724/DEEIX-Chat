import type { MessageProcessTraceResponse, MessageTraceBlockResponse, MessageTraceEventResponse } from '@deeix/api-contract';
import { agentTraceEventKind, isAssistantTextEvent, splitReplyProcess } from '@deeix/core/chat/reply-process';
import { parseToolTraceCalls, toolTraceCallID, toolTraceStatus, type ToolTraceCall } from '@deeix/core/chat/tool-result-presentation';
import type { ChatMessage } from '../runtime/types';

type TraceBlock = MessageTraceBlockResponse | MessageTraceEventResponse;
export type TraceScope = 'all' | 'agent' | 'system';
export type InlineTraceStep =
  | { key: string; kind: 'think' | 'process' | 'assistant_text'; block: TraceBlock; text: string }
  | { key: string; kind: 'tool'; block: TraceBlock; call: ToolTraceCall; text: string };

function traceKind(event: MessageTraceEventResponse): InlineTraceStep['kind'] {
  if (isAssistantTextEvent(event)) return 'assistant_text';
  return agentTraceEventKind(event) ?? 'process';
}

export function hasSystemTrace(trace: MessageProcessTraceResponse | undefined) {
  return Boolean(trace?.process?.contentMarkdown?.trim() || trace?.events?.some(event => traceKind(event) === 'process' && event.contentMarkdown?.trim()));
}

export function hasInlineTrace(trace: MessageProcessTraceResponse | undefined, reasoningText: string | undefined, showProcess: boolean) {
  return Boolean(reasoningText?.trim() || trace?.upstreamThink?.contentMarkdown?.trim() || trace?.tools
    || (showProcess && trace?.process?.contentMarkdown?.trim()) || trace?.events?.some((event) => {
      const kind = traceKind(event);
      return kind === 'tool' || ((kind === 'think' || (kind === 'process' && showProcess)) && event.contentMarkdown?.trim());
    }));
}

export function completedReplyProcess(message: ChatMessage) {
  if (message.role !== 'assistant' || message.streaming || message.status !== 'success') return undefined;
  return splitReplyProcess({
    status: message.status, hasProcess: hasInlineTrace(message.processTrace, message.reasoningText, false),
    events: message.processTrace?.events, content: message.content, hasAttachments: message.attachmentsList.length > 0,
  });
}

export function buildInlineTraceSteps(trace: MessageProcessTraceResponse | undefined, reasoningText: string | undefined, showProcess: boolean,
  lastProcessSeq = Infinity, scope: TraceScope = 'all'): InlineTraceStep[] {
  const steps: InlineTraceStep[] = [];
  const toolIndexes = new Map<string, number>();

  function add(kind: InlineTraceStep['kind'], key: string, block: TraceBlock) {
    if ((scope === 'agent' && kind === 'process') || (scope === 'system' && kind !== 'process')) return;
    if (kind === 'tool') {
      const calls = parseToolTraceCalls(block.payloadJSON);
      for (const [index, call] of (calls.length ? calls : [{}]).entries()) {
        const id = toolTraceCallID(call);
        const existingIndex = id ? toolIndexes.get(id) : undefined;
        const next: InlineTraceStep = { key: id ? `tool:${id}` : `${key}:${index}`, kind, block, call, text: calls.length ? '' : block.contentMarkdown };
        if (existingIndex === undefined) {
          if (id) toolIndexes.set(id, steps.length);
          steps.push(next);
        } else {
          const previous = steps[existingIndex];
          if (previous.kind !== 'tool') continue;
          const status = toolTraceStatus(previous.call.status || previous.block.status);
          const nextStatus = toolTraceStatus(call.status || block.status);
          const update = status === 'active' || status === 'unknown' || (nextStatus !== 'active' && nextStatus !== 'unknown');
          if (update) steps[existingIndex] = { ...next, call: { ...previous.call, ...Object.fromEntries(Object.entries(call).filter(([, value]) => value !== undefined && value !== '')) } };
        }
      }
      return;
    }
    if (kind === 'process' && !showProcess) return;
    const text = block.contentMarkdown;
    if (text?.trim()) steps.push({ key, kind, block, text });
  }

  const events = [...(trace?.events ?? [])].sort((left, right) => left.seq - right.seq);
  const kinds = new Set<InlineTraceStep['kind']>();
  for (const event of events) {
    const kind = traceKind(event);
    if (kind === 'assistant_text' && event.seq > lastProcessSeq) continue;
    add(kind, event.eventID || `event:${event.seq}`, event);
    kinds.add(kind);
  }

  const thinking = trace?.upstreamThink;
  const fallback = thinking?.contentMarkdown || reasoningText || '';
  if (scope !== 'system' && fallback.trim()) {
    const lastThought = steps.findLastIndex((step) => step.kind === 'think');
    if (lastThought < 0) {
      const block = thinking || { contentMarkdown: fallback, status: '', title: '', summary: '', updatedAt: '' };
      const row: InlineTraceStep = { key: `think:${thinking?.roundID || 'latest'}`, kind: 'think', text: fallback, block };
      if (toolTraceStatus(block.status) === 'active') steps.push(row);
      else steps.unshift(row);
    } else if (thinking) {
      const sameRound = thinking.roundID && steps[lastThought].block.roundID === thinking.roundID;
      const sameText = fallback === steps[lastThought].text;
      if (sameRound && fallback.length > steps[lastThought].text.length) {
        steps[lastThought] = { ...steps[lastThought], text: fallback };
      } else if (!sameRound && !sameText && thinking.roundID && toolTraceStatus(thinking.status) === 'active') {
        add('think', `think:${thinking.roundID}`, thinking);
      }
    }
  }
  if (!kinds.has('tool') && trace?.tools) add('tool', `tools:${trace.tools.roundID || 'latest'}`, trace.tools);
  if (!kinds.has('process') && trace?.process) add('process', 'process', trace.process);
  return steps;
}
