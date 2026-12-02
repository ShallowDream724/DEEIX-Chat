import assert from 'node:assert/strict';
import test from 'node:test';
import { buildInlineTraceSteps } from './message-trace-model.ts';

function event(seq, eventType, contentMarkdown, tool_calls, attrs = {}) {
  return {
    eventID: `event-${seq}`, seq, eventType, contentMarkdown, status: 'completed',
    summary: '系统生成的摘要', ...(tool_calls ? { payloadJSON: JSON.stringify({ tool_calls }) } : {}), ...attrs,
  };
}

test('temporary messages retain only source reasoning and keep stable tool rows in stream order', () => {
  const start = event(2, 'tool', '', [{ tool_call_id: 'call', name: 'web_search', status: 'searching', input_detail: '{"query":"site:gov.cn"}' }]);
  const emptyThinking = event(1, 'think', '');
  const actualThinking = event(3, 'think', '需要先查看报告。');
  const finished = event(4, 'tool', '', [{ tool_call_id: 'call', status: 'failed', error: '上游错误' }]);
  const unknown = event(5, 'tool', '', [{ tool_call_id: 'mcp', type: 'mcp', name: 'unknown', display_name: '内部报表', status: 'success' }]);
  const search = buildInlineTraceSteps({ events: [start, emptyThinking] }, undefined, false);
  assert.deepEqual(search.map(({ key }) => key), ['tool:call']);
  const steps = buildInlineTraceSteps({ events: [unknown, finished, emptyThinking, actualThinking, start] }, undefined, false);
  assert.deepEqual(steps.map(({ key, kind }) => [key, kind]), [['tool:call', 'tool'], ['event-3', 'think'], ['tool:mcp', 'tool']]);
  assert.equal(steps[0].call.status, 'failed');
  assert.equal(steps[0].call.name, 'web_search');
  assert.equal(steps[0].call.input_detail, '{"query":"site:gov.cn"}');
  assert.equal(steps[1].text, '需要先查看报告。');
  assert.equal(steps[2].call.display_name, '内部报表');
});
