import type { DirectIdentityPort } from './transport';

// Deciding when an identity is *rejected* rather than merely unlucky is the
// whole safety property here: replacing on ordinary network trouble burns a
// usable identity and churns the vendor's device table.
//
// Conditions, all required:
//  1. the provider said the session/device itself failed (not a timeout, not a
//     socket drop, not "no speech");
//  2. the attempt produced no transcript at all — partial text means the device
//     was accepted and only the tail went wrong.
export type RejectionSignal = { reason: 'provider-failed' | 'protocol'; producedText: boolean };

export function isIdentityRejection(signal: RejectionSignal) {
  if (signal.producedText) return false;
  return signal.reason === 'provider-failed' || signal.reason === 'protocol';
}

export type RejectionOutcome = {
  /** True when the stored identity was dropped and the next attempt renews it. */
  replaced: boolean;
};

/**
 * Applies the policy and produces the message to surface. `replaced` false means
 * the throttle held, so the caller must not imply a fresh device.
 */
export async function applyRejection(identity: DirectIdentityPort | undefined, signal: RejectionSignal): Promise<RejectionOutcome> {
  if (!identity || !isIdentityRejection(signal)) return { replaced: false };
  const replaced = await identity.reject().catch(() => false);
  return { replaced };
}

/** Copy shown when the provider refused the device, split by throttle outcome. */
export function rejectionMessage(replaced: boolean) {
  return replaced
    ? '语音服务拒识了本机设备，已更换设备，请再说一次'
    : '语音服务拒识了本机设备，请稍后再说一次';
}
