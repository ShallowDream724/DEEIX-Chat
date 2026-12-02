import type { MessageProcessTraceResponse, MessageTraceBlockResponse, MessageTraceEventResponse } from '@deeix/api-contract';
import { parseToolTraceCalls, toolTraceCallID, toolTraceStatus, type ToolTraceCall } from '@deeix/core/chat/tool-result-presentation';

type TraceBlock = MessageTraceBlockResponse | MessageTraceEventResponse;
export type InlineTraceStep =
  | { key: string; kind: 'think' | 'process'; block: TraceBlock; text: string }
  | { key: string; kind: 'tool'; block: TraceBlock; call: ToolTraceCall; text: string };

function traceKind(event: MessageTraceEventResponse): InlineTraceStep['kind'] {
  if (event.stage === 'think' || event.phase === 'upstream_think' || event.eventType === 'think') return 'think';
  if (event.stage === 'tool' || event.phase === 'tools' || event.eventType === 'tool') return 'tool';
  return 'process';
}

export function hasInlineTrace(trace: MessageProcessTraceResponse | undefined, reasoningText: string | undefined, showProcess: boolean) {
  return Boolean(reasoningText?.trim() || trace?.upstreamThink?.contentMarkdown?.trim() || trace?.tools
    || (showProcess && trace?.process?.contentMarkdown?.trim()) || trace?.events?.some((event) => {
      const kind = traceKind(event);
      return kind === 'tool' || ((kind === 'think' || showProcess) && event.contentMarkdown?.trim());
    }));
}

export function buildInlineTraceSteps(trace: MessageProcessTraceResponse | undefined, reasoningText: string | undefined, showProcess: boolean): InlineTraceStep[] {
  const steps: InlineTraceStep[] = [];
  const toolIndexes = new Map<string, number>();

  function add(kind: InlineTraceStep['kind'], key: string, block: TraceBlock) {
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
    add(kind, event.eventID || `event:${event.seq}`, event);
    kinds.add(kind);
  }

  const thinking = trace?.upstreamThink;
  const fallback = thinking?.contentMarkdown || reasoningText || '';
  if (fallback.trim()) {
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
