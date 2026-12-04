import assert from 'node:assert/strict';
import test from 'node:test';
import { buildInlineTraceSteps, completedReplyProcess } from './message-trace-model.ts';
import { agentTraceDurationMS, formatReplyProcessDuration } from '@deeix/core/chat/reply-process';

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

test('only the continuous trailing answer follows the last process item', () => {
  const events = [event(1, 'think', '思考'), event(2, 'assistant_text', '我先查资料'), event(3, 'tool', '查询'),
    event(4, 'assistant_text', '再读原文'), event(5, 'tool', '读取'), event(6, 'assistant_text', '最终回复第一段')];
  const saved = { role: 'assistant', status: 'success', content: '最终回复第二段', attachmentsList: [], processTrace: { events: [...events].reverse() } };
  const split = completedReplyProcess(saved, false);
  assert.deepEqual(split, { lastProcessSeq: 5, finalText: '最终回复第一段\n\n最终回复第二段' });
  assert.deepEqual(buildInlineTraceSteps(saved.processTrace, '', false, split.lastProcessSeq).map(s => s.text),
    ['思考', '我先查资料', '查询', '再读原文', '读取']);
  assert.equal(completedReplyProcess({ ...saved, streaming: true }, false), undefined);
  for (const status of ['pending', 'interrupted', 'error', 'blocked', 'unknown']) {
    assert.equal(completedReplyProcess({ ...saved, status }, false), undefined);
  }
  assert.equal(completedReplyProcess({ ...saved, processTrace: { events: events.slice(0, 5) }, content: ' ' }, false), undefined);
  assert.ok(completedReplyProcess({ ...saved, content: '', processTrace: { tools: {} }, attachmentsList: [{ fileID: 'image' }] }, false));
  assert.equal(completedReplyProcess({ ...saved, processTrace: undefined }, false), undefined);
});

test('old aggregate traces use the saved answer without inferring boundaries from paragraphs', () => {
  const content = '我先介绍背景。\n\n然后给出结论。';
  assert.deepEqual(completedReplyProcess({ role: 'assistant', status: 'success', reasoningText: '推理', attachmentsList: [], content }, true),
    { lastProcessSeq: -1, finalText: content });
});

test('process duration uses whole units and preserves the unknown duration fallback', () => {
  for (const [duration, label] of [[42_999, '用时 42s'], [60_000, '用时 1m 0s'], [2_333_000, '用时 38m 53s'],
    [3_600_000, '用时 1h 0m'], [7_500_000, '用时 2h 5m'], [86_400_000, '用时 1d 0h'], [97_200_000, '用时 1d 3h']]) {
    assert.equal(formatReplyProcessDuration(duration), label);
  }
  for (const duration of [undefined, 0, -1, NaN, Infinity]) assert.equal(formatReplyProcessDuration(duration), '处理过程');
});

test('the process header times the observed reasoning and tool rounds across both clients', () => {
  const time = seconds => new Date(1_700_000_000_000 + seconds * 1000).toISOString();
  const think = { eventType: 'think', roundID: 'a', startedAt: time(2), endedAt: time(8) };
  const tool = { eventType: 'tool', roundID: 'a', startedAt: time(4), endedAt: time(15) };
  const transcript = { eventType: 'assistant_text', startedAt: time(0), endedAt: time(100) };
  const aggregate = { roundID: 'a', startedAt: time(2), updatedAt: time(101) };
  assert.equal(agentTraceDurationMS([transcript, think, tool], aggregate), 13_000);
  assert.equal(agentTraceDurationMS([think], aggregate, { roundID: 'b', startedAt: time(17), endedAt: time(25) }), 23_000);
  assert.equal(agentTraceDurationMS([think, { ...tool, endedAt: undefined }], aggregate), undefined);
  assert.equal(agentTraceDurationMS([think], aggregate, { roundID: 'unknown', startedAt: time(18) }), undefined);
  assert.equal(agentTraceDurationMS([{ ...think, endedAt: time(1) }]), undefined);
});

test('system preparation remains separate from the agent rounds', () => {
  const events = [event(1, 'process', '检索准备'), event(2, 'think', '先核对'), event(3, 'tool', '查询')];
  const saved = { role: 'assistant', status: 'success', content: '答复', attachmentsList: [], processTrace: { events } };
  assert.deepEqual(buildInlineTraceSteps(saved.processTrace, '', true, 3, 'agent').map(s => s.kind), ['think', 'tool']);
  assert.deepEqual(buildInlineTraceSteps(saved.processTrace, '', true, 3, 'system').map(s => s.text), ['检索准备']);
  assert.equal(completedReplyProcess({ ...saved, processTrace: { events: [events[0]] } }), undefined);
});
