// Native status updates arrive every 150ms during playback. Leave a small
// margin for clock and decoder rounding at the end of the segment.
const truncationToleranceMS = 250;
const resumeOverlapSeconds = 0.4;

export function isReplyAudioTruncated(durationMS: number | undefined, positionSeconds: number) {
  return durationMS !== undefined && Number.isFinite(durationMS) && durationMS > 0 &&
    Number.isFinite(positionSeconds) && positionSeconds >= 0 &&
    durationMS - positionSeconds * 1000 > truncationToleranceMS;
}

export function replyAudioResumeStart(positionSeconds: number) {
  return Number.isFinite(positionSeconds) ? Math.max(0, positionSeconds - resumeOverlapSeconds) : 0;
}
