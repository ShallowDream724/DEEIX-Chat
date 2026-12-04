import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isReplyAudioTruncated, replyAudioResumeStart } from './reply-audio-resume.ts';

test('detects a short native EOF outside the timing tolerance', () => {
  assert.equal(isReplyAudioTruncated(4000, 4), false);
  assert.equal(isReplyAudioTruncated(4000, 3.75), false);
  assert.equal(isReplyAudioTruncated(4000, 3.749), true);
  assert.equal(isReplyAudioTruncated(4000, 0), true);
  assert.equal(isReplyAudioTruncated(4000, 4.05), false);
});

test('compares only when a usable duration and native position are available', () => {
  assert.equal(isReplyAudioTruncated(undefined, 1), false);
  assert.equal(isReplyAudioTruncated(0, 1), false);
  assert.equal(isReplyAudioTruncated(Infinity, 1), false);
  assert.equal(isReplyAudioTruncated(4000, NaN), false);
  assert.equal(isReplyAudioTruncated(4000, -1), false);
});

test('resumes with 400 ms of overlap and clamps to the beginning', () => {
  assert.equal(replyAudioResumeStart(3), 2.6);
  assert.equal(replyAudioResumeStart(0.2), 0);
  assert.equal(replyAudioResumeStart(NaN), 0);
});
