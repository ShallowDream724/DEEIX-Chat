import assert from 'node:assert/strict';
import test from 'node:test';
import { createTimelineVisibility } from './timeline-visibility.ts';

test('scrolling notifies only resources whose message entered or left the viewport', () => {
  const timeline = createTimelineVisibility();
  const first = timeline.message('first');
  const second = timeline.message('second');
  const events = [];
  timeline.update(['first']);
  assert.equal(first.read(), true);
  const stop = first.subscribe(() => events.push(['first', first.read()]));
  second.subscribe(() => events.push(['second', second.read()]));
  timeline.update(['first', 'second']);
  timeline.update(['second', 'first']);
  timeline.update(['second']);
  stop();
  timeline.update(['first']);
  assert.deepEqual(events, [['second', true], ['first', false], ['second', false]]);
});
