import { isRecord, parseJSON, readFiniteNumber, readString } from '@deeix/core/type-guards';
import type { ChatMessage } from './types';

export type UpstreamDebug = {
  request?: { method: string; path: string; body: string };
  response?: { status: number; body: string };
};

export function readUpstreamDebug(value: unknown): UpstreamDebug | undefined {
  if (!isRecord(value)) return;
  const request = isRecord(value.request) ? {
    method: readString(value.request, 'method') || '',
    path: readString(value.request, 'path') || '',
    body: readString(value.request, 'body') || '',
  } : undefined;
  const response = isRecord(value.response) ? {
    status: readFiniteNumber(value.response, 'statusCode') || 0,
    body: readString(value.response, 'body') || '',
  } : undefined;
  if (request?.body || request?.method || request?.path || response?.body || response?.status) return { request, response };
}

export function messageUpstreamDebug(message: ChatMessage): UpstreamDebug | undefined {
  if (message.status !== 'error' && message.status !== 'interrupted') return;
  const trace = message.processTrace;
  const payloads = [trace?.process?.payloadJSON, trace?.tools?.payloadJSON, trace?.upstreamThink?.payloadJSON,
    ...(trace?.events ?? []).map((event) => event.payloadJSON)];
  const score = (value?: UpstreamDebug) => Number(Boolean(value?.request?.body)) * 8 + Number(Boolean(value?.response?.body)) * 8
    + Number(Boolean(value?.request?.path)) * 2 + Number(Boolean(value?.response?.status));
  let best = message.upstreamDebug;
  for (const payload of payloads) {
    if (!payload) continue;
    const parsed = parseJSON(payload);
    const details = isRecord(parsed) ? readUpstreamDebug(parsed.upstream_debug) : undefined;
    if (score(details) > score(best)) best = details;
  }
  return best;
}
