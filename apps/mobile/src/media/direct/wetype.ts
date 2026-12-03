import { decryptECB, encryptECB } from './aes';
import { bytesToHex } from './bytes';
import { createKeypair, sharedSecretHex, type Keypair } from './wetype-keys';
import { fieldData, fieldVarint, parseProto, ProtoWriter } from './proto';
import { snappyDecode, snappyEncode } from './snappy';
import { connect, type Connection } from './socket';
import { applyRejection } from './rejection';
import { keepWarmed, takeWarmed, type WetypeSession } from './warm-pool';
import { REJECTED, type DirectIdentity, type DirectIdentityPort, type DirectOptions, type DirectTransport } from './transport';

// Wire adapter for the WeType input-method transport. Field numbers come from
// the server-side Go adapter in infra/speech, which was itself checked against
// VoiceKey 0f559e35. Nothing here is guessed: every constant below is exercised
// by wetype-compat.test.mjs.
const HOST = 'wetype.weixin.qq.com';
const ENDPOINT = `wss://${HOST}/`;
const PROTOCOL = 'wxws_pb';
const SIGN_KEY = 'zN7rB3bL4pO8jW1o';
const BOOT_KEY = toKey('D4Y5U3Y2M0C0T7N4P1P7O2N6E1I2Y1U6');
const CLIENT_VERSION = '2.2.3(657)';
const OS_TYPE = '5';
const PACKAGE_TYPE = '3';
const SYSTEM_VERSION = '27.0.0';
const SCENE = '2';
const MACHINE = 'Mac16,12';
const CMD_AUTH = 2147483646;
const CMD_GEN_UIN = 0x7ffffdfd;
const CMD_READY = 8074;
const CMD_VOICE = 4548;
const OPUS_HEADER = toBytes('#!OPUS_RAW_V1');
const FRAMES_PER_BATCH = 6;
const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 10_000;

function toBytes(value: string) {
  return new TextEncoder().encode(value);
}

function toKey(value: string) {
  if (value.length !== 32) throw new RangeError('WeType keys are 32 characters');
  return toBytes(value);
}

export type WetypeTransport = DirectTransport & {
  /** Stable per attempt; becomes the upstream voice id without dashes. */
};

export type WetypeOptions = DirectOptions & {
  identity: DirectIdentityPort;
};

type RequestInit = {
  path: string;
  /**
   * Body factory rather than bytes: a resend after reconnecting runs against a
   * new shared secret, so a body encrypted for the dead connection would not
   * decrypt. Only the caller knows how to rebuild it.
   */
  body: () => Uint8Array;
  command: number;
  compression: '1' | '2';
  token?: string;
};

class FrameCounter {
  private task = 0;
  next(command: number) {
    const special = command === CMD_AUTH || command === CMD_GEN_UIN;
    if (special) return command;
    this.task++;
    return this.task;
  }
}

// The handshake needs an identity that survives restarts, otherwise upstream
// issues a new UIN for every recording. DirectIdentity.deviceID carries the
// device string and .uin the issued user number.
export type WetypeIdentity = DirectIdentity;

/**
 * Builds and sends, then reads one reply. This is the only place that talks to
 * the socket, so the retry below can replay a request by calling it again with
 * the same body factory.
 */

export async function createWetypeTransport(options: WetypeOptions): Promise<WetypeTransport> {
  // A warmed connection skips the handshake entirely, which is the whole point:
  // the key exchange happens between recordings instead of after the user has
  // already started speaking. Such a socket may have died while idle, so the
  // first request that fails on one reconnects once and resends the same request.
  const borrowed = takeWarmed<WetypeSession>(options.scope);
  // A warmed socket that already failed is no better than none: discard it so the
  // attempt starts from a clean handshake instead of burning the retry.
  const warmed = borrowed?.socket.usable ? borrowed : undefined;
  if (borrowed && !warmed) borrowed.socket.close();
  // The socket outlives the signal that opened it, so cancellation has to be
  // re-armed for this attempt.
  warmed?.socket.setSignal(options.signal);
  let socket = warmed?.socket ?? await openSocket(options.signal);
  // True only while the connection still comes from the pool and has not failed.
  // Exactly one retry is allowed per attempt, so it is cleared on the way in.
  let reused = Boolean(warmed);
  let shared = warmed?.shared;
  let keypair: Keypair | undefined;
  // Task ids keep ascending on a borrowed connection: the peer tracks them per
  // connection, not per session, so restarting at 1 could repeat a used id.
  const counter = warmed?.counter ?? new FrameCounter();
  let identity = await options.identity.load();

  /** Builds, sends and reads one request. Signature lives in the headers. */
  const transact = async (init: RequestInit) => {
    const task = counter.next(init.command);
    const timestamp = String(Date.now());
    const trace = bytesToHex(options.randomBytes(8));
    const body = init.body();
    const checksum = await md5Hex(body);
    const commandText = String(init.command);
    const taskText = String(task);
    const parts = [OS_TYPE, CLIENT_VERSION, SCENE];
    if (init.command === CMD_AUTH) parts.push(timestamp, checksum, trace, commandText);
    else if (init.command === CMD_GEN_UIN) parts.push(timestamp, checksum, init.token ?? '', trace, commandText);
    else parts.push(commandText, '0', timestamp, checksum, identity?.uin ?? '0', trace, taskText);
    const signature = await sha256Hex(parts.join('') + SIGN_KEY);

    const headers: [string, string][] = [
      ['Kb-Uin', identity?.uin ?? '0'],
      ['Kb-OsType', OS_TYPE],
      ['Kb-Version', CLIENT_VERSION],
      ['Kb-SystemVersion', SYSTEM_VERSION],
      ['Kb-PackageType', PACKAGE_TYPE],
      ['Use_DebugNet', '0'],
      ['Kb-TimeStamp', timestamp],
      ['Kb-BodyMd5', checksum],
      ['Kb-TraceId', trace],
      ['Kb-TaskId', taskText],
      ['Kb-Scene', SCENE],
      ['Kb-Sign', signature.toUpperCase()],
      ['Content-Length', String(body.byteLength)],
      ['Kb-CompressionType', init.compression],
      ['Content-Type', 'application/octet-stream'],
      ['HOST', HOST],
    ];
    if (init.token) headers.push(['Kb-GenUinToken', init.token]);
    if (init.command === CMD_AUTH || init.command === CMD_GEN_UIN) headers.push(['Kb-DeviceCodeRestrictionV2', '1']);
    if (init.command !== CMD_AUTH) {
      headers.push(['Kb-CmdId', commandText], ['Kb-SubCmdId', '0']);
      if (shared && shared.byteLength >= 4) headers.push(['Kb-SharedKeySuffix', byteSliceText(shared, shared.byteLength - 4)]);
    }
    const envelope = new ProtoWriter().string(1, 'POST').string(3, init.path).string(4, '');
    for (const [name, value] of headers) envelope.message(5, new ProtoWriter().string(1, name).string(2, value));
    envelope.bytes(6, body);
    socket.send(new ProtoWriter().varint(1, 0).varint(2, 0).varint(3, task).message(5, envelope).finish());

    const reply = parseProto(await socket.receiveBinary(READ_TIMEOUT_MS));
    const fields = parseProto(fieldData(reply, 4) ?? new Uint8Array(0));
    const status = fieldVarint(fields, 2);
    const replyBody = fieldData(fields, 5) ?? new Uint8Array(0);
    const replyHeaders = new Map<string, string>();
    for (const field of fields) {
      if (field.number === 5 || !field.data) continue;
      // Some header values are plain text ("OK"), so a failed pair parse is
      // expected and must not abort the read.
      try {
        const pair = parseProto(field.data);
        if (pair.length >= 2 && pair[0].data) {
          replyHeaders.set(new TextDecoder().decode(pair[0].data).toLowerCase(), new TextDecoder().decode(pair[1].data ?? new Uint8Array(0)));
        }
      } catch {
        // Not a header pair.
      }
    }
    return { status, body: replyBody, headers: replyHeaders };
  };

  /**
   * One request, retried once on a freshly established connection when the
   * connection came from the pool. The body is rebuilt by the caller on the
   * retry because the new connection has a new shared secret; callers must
   * therefore keep the plaintext around, which they already do.
   */
  const request = async (init: RequestInit) => {
    try {
      return await transact(init);
    } catch (error) {
      // A refusal is the peer's answer, not a dead socket.
      if (!reused || (error instanceof Error && error.message === REJECTED)) throw error;
      reused = false;
      if (options.signal.aborted) throw error;
      await reconnect();
      return await transact(init);
    }
  };

  const exchange = async (isNew: boolean) => {
    keypair ??= createKeypair(options.randomBytes);
    const payload = (): Uint8Array => {
      const writer = new ProtoWriter().string(1, keypair!.publicHex).string(2, keypair!.publicHex);
      if (isNew) writer.varint(3, 1);
      writer.string(4, identity?.deviceID ?? '');
      if (!isNew) writer.varint(5, Number(identity?.uin ?? '0'));
      return writer.string(7, '').string(8, MACHINE).string(9, '').finish();
    };
    const reply = await request({ path: '/oauth_pubkey_v2', body: () => encryptECB(BOOT_KEY, payload()), command: CMD_AUTH, compression: '1' });
    if (reply.status !== 200) throw new Error(REJECTED);
    const plain = parseProto(decryptECB(BOOT_KEY, reply.body));
    const serverPublic = new TextDecoder().decode(fieldData(plain, 2));
    const token = new TextDecoder().decode(fieldData(plain, 4));
    if (isNew && !token) throw new Error('语音服务没有签发设备凭据');
    if (!serverPublic) throw new Error('语音服务没有返回密钥');
    shared = sharedSecretHex(keypair, serverPublic);
    return { token, serverPublic };
  };

  // The device string is generated locally, so a rejected identity is cheap to
  // rebuild in place: drop the UIN, mint a new device, and retry the exchange
  // once. Only a refused handshake qualifies; network errors surface as-is.
  const renewIdentity = async () => {
    await options.identity.reject().catch(() => false);
    identity = { deviceID: buildDevice(options.randomBytes), uin: '0' };
    keypair = undefined;
    return exchange(true);
  };

  /** Full handshake. Runs on a cold connection and after a failed warm one. */
  const handshake = async () => {
    await request({ path: '/timestamp', body: () => new Uint8Array(0), command: 0, compression: '1' });
    if (!identity) identity = { deviceID: buildDevice(options.randomBytes), uin: '0' };
    let greeting: Awaited<ReturnType<typeof exchange>>;
    try {
      greeting = await exchange(identity.uin === '0');
    } catch {
      // A stored identity that no longer handshakes is treated as refused.
      if (!identity) throw new Error(REJECTED);
      greeting = await renewIdentity();
      await options.identity.save(identity);
    }
    const { token, serverPublic } = greeting;
    if (identity.uin === '0') {
      // Field 2 carries the server public key, not the derived secret.
      const payload = (): Uint8Array => new ProtoWriter()
        .string(1, identity!.deviceID).string(2, serverPublic).string(4, token).finish();
      const reply = await request({ path: '/gen_uin_v2', body: () => encryptECB(shared!, payload()), command: CMD_GEN_UIN, compression: '1', token });
      if (reply.status !== 200) throw new Error(REJECTED);
      const plain = parseProto(decryptECB(shared!, reply.body));
      const uin = fieldVarint(plain, 2);
      if (!uin) throw new Error(REJECTED);
      identity = { ...identity, uin: String(uin) };
      await options.identity.save(identity);
    }
    const ready = await request({ path: '/api_v2', body: () => encryptECB(shared!, new Uint8Array(0)), command: CMD_READY, compression: '1' });
    if (ready.status !== 200) throw new Error(REJECTED);
  };

  /** Replaces the socket and re-establishes everything that depends on it. */
  const reconnect = async () => {
    socket.close();
    socket = await openSocket(options.signal);
    await handshake();
  };

  if (warmed) {
    // Anything still queued belongs to the finished session and would be read as
    // the reply to the first request of this one.
    socket.drain();
  } else {
    try {
      await handshake();
    } catch (error) {
      socket.close();
      throw error;
    }
  }

  const voiceId = options.sessionID.replace(/-/g, '');
  let batch: Uint8Array[] = [];
  let sequence = 0;
  let total = 0;
  let text = '';
  let closed = false;
  let pending: Promise<void> = Promise.resolve();

  // `sequence === 0` re-sends an end request without audio, which is how the
  // protocol polls for a late whole-recording correction.
  const upload = async (end: boolean, resend = false): Promise<string> => {
    if (closed) return '';
    let audio = new Uint8Array(0);
    if (resend) {
      sequence = 0;
    } else {
      sequence++;
      const parts: Uint8Array[] = [];
      if (sequence === 1) parts.push(OPUS_HEADER, new Uint8Array([2, 1, 0]));
      for (const frame of batch) parts.push(new Uint8Array([frame.byteLength & 0xff, frame.byteLength >> 8]), frame);
      audio = concat(parts);
      total += audio.byteLength;
      batch = [];
    }
    const payload = new ProtoWriter().string(2, voiceId);
    if (audio.byteLength) payload.bytes(4, audio);
    payload.varint(5, 5);
    if (end) payload.varint(6, 1);
    payload.varint(7, sequence);
    if (total > 0) payload.varint(11, total);
    payload.varint(22, 1).varint(23, 1).varint(24, 1);
    const plainBody = payload.finish();
    const reply = await request({ path: '/api_v2', body: () => encryptECB(shared!, snappyEncode(wrap(plainBody))), command: CMD_VOICE, compression: '2' });
    if (reply.status !== 200) throw new Error('语音识别暂不可用');
    let plain = decryptECB(shared!, reply.body);
    if (compressed(reply.headers)) plain = snappyDecode(plain);
    let fields = parseProto(plain);
    const inner = fieldData(fields, 1);
    if (inner?.byteLength) fields = parseProto(inner);
    const current = new TextDecoder().decode(fieldData(fields, 4));
    if (current) {
      text = current;
      transport.onSnapshot(current);
    }
    return new TextDecoder().decode(fieldData(fields, 14));
  };

  const transport: WetypeTransport = {
    ready: Promise.resolve(),
    push(packet) {
      if (closed || !packet.byteLength) return;
      batch.push(packet);
      if (batch.length < FRAMES_PER_BATCH) return;
      const frames = batch;
      batch = [];
      pending = pending.then(async () => {
        if (closed) return;
        // Frames captured while the previous batch is in flight stay queued.
        const held = batch;
        batch = frames;
        try {
          await upload(false);
        } finally {
          batch = held.concat(batch);
        }
      });
      // A rejected upload would otherwise surface only at `finish`, after the
      // user has waited for a result. Marking the pipeline lets the next flush
      // observe it first.
      pending.catch(() => undefined);
    },
    async finish() {
      await pending;
      if (closed) return text;
      let polished = await upload(true);
      // Only an end acknowledgement establishes the whole-recording correction;
      // an earlier utterance may already have carried a stale one.
      for (let attempt = 0; attempt < 8 && !polished; attempt++) {
        await delay(250, options.signal);
        polished = await upload(true, true);
      }
      if (polished) text = polished;
      release(true);
      return text;
    },
    close() {
      if (closed) return;
      release(false);
    },
    onSnapshot: () => {},
  };

  /**
   * Ends this attempt. `keep` decides whether the connection survives: after a
   * clean finish the next recording can borrow it, while a cancel or failure
   * leaves the peer in an unknown state and is cheaper to redo from scratch.
   */
  function release(keep: boolean) {
    closed = true;
    // A connection is only worth keeping while it is still open and has a secret.
    if (!keep || !shared || !socket.usable) {
      socket.close();
      return;
    }
    const kept = { socket, shared, counter };
    keepWarmed(kept satisfies WetypeSession, options.scope, () => socket.close());
  }

  return transport;
}

function compressed(headers: Map<string, string>) {
  const value = headers.get('kb-compressiontype') ?? headers.get('compressiontype');
  return value === '2';
}

/** Appends the frame length prefix the upstream batch format requires. */
function wrap(body: Uint8Array) {
  return new ProtoWriter().bytes(1, body).finish();
}

function concat(parts: Uint8Array[]) {
  let length = 0;
  for (const part of parts) length += part.byteLength;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function byteSliceText(bytes: Uint8Array, from: number) {
  return new TextDecoder().decode(bytes.subarray(from));
}

function buildDevice(randomBytes: (length: number) => Uint8Array) {
  const suffix = bytesToHex(randomBytes(6));
  const body = 'MAC' + '0'.repeat(9) + MACHINE + suffix;
  return body + md5HexSync(body + SIGN_KEY);
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('录音已取消'));
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('录音已取消'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}



async function openSocket(signal: AbortSignal) {
  return connect({ url: ENDPOINT, protocols: [PROTOCOL], headers: { origin: '' }, signal, openTimeout: 10_000 });
}

// Digests are local because neither React Native nor Node's WebCrypto expose a
// consistent set (Node has no MD5 in subtle, Hermes has no subtle at all).
// Keeping both here makes the adapter behave identically in tests and on device.
async function md5Hex(bytes: Uint8Array) {
  return toHex(md5(bytes));
}

function md5HexSync(value: string) {
  return toHex(md5(toBytes(value)));
}

function sha256Hex(value: string) {
  return toHex(sha256(toBytes(value)));
}

function toHex(bytes: Uint8Array) {
  return bytesToHex(bytes).toUpperCase();
}

export const md5ForTest = (bytes: Uint8Array) => toHex(md5(bytes));
export const sha256ForTest = (bytes: Uint8Array) => toHex(sha256(bytes));

const SHA256_K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256(input: Uint8Array): Uint8Array {
  const padded = new Uint8Array(((input.byteLength + 8) >>> 6) * 64 + 64);
  padded.set(input);
  padded[input.byteLength] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.byteLength - 8, Math.floor(input.byteLength / 0x20000000));
  view.setUint32(padded.byteLength - 4, (input.byteLength * 8) >>> 0);

  const state = Uint32Array.from([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const schedule = new Uint32Array(64);
  for (let offset = 0; offset < padded.byteLength; offset += 64) {
    for (let index = 0; index < 16; index++) schedule[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index++) {
      const first = schedule[index - 15];
      const second = schedule[index - 2];
      const s0 = ror(first, 7) ^ ror(first, 18) ^ (first >>> 3);
      const s1 = ror(second, 17) ^ ror(second, 19) ^ (second >>> 10);
      schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) >>> 0;
    }
    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];
    let e = state[4];
    let f = state[5];
    let g = state[6];
    let h = state[7];
    for (let index = 0; index < 64; index++) {
      const t1 = (h + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[index] + schedule[index]) >>> 0;
      const t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let index = 0; index < 8; index++) outView.setUint32(index * 4, state[index]);
  return out;
}

function ror(value: number, shift: number) {
  return (value >>> shift) | (value << (32 - shift));
}

// Small MD5 core. WebCrypto does not offer MD5 everywhere, and the device
// signature needs it synchronously while the handshake header checksum is only
// 16 bytes, so a compact implementation is preferable to a native round trip.
const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_TABLE = Uint32Array.from({ length: 64 }, (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32));

function md5(input: Uint8Array): Uint8Array {
  const length = input.byteLength;
  const padded = new Uint8Array(((length + 8) >>> 6) * 64 + 64);
  padded.set(input);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.byteLength - 8, (length * 8) >>> 0, true);
  view.setUint32(padded.byteLength - 4, Math.floor(length / 0x20000000), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const words = new Uint32Array(16);
  for (let offset = 0; offset < padded.byteLength; offset += 64) {
    for (let index = 0; index < 16; index++) words[index] = view.getUint32(offset + index * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let index = 0; index < 64; index++) {
      let f: number;
      let g: number;
      if (index < 16) {
        f = (b & c) | (~b & d);
        g = index;
      } else if (index < 32) {
        f = (d & b) | (~d & c);
        g = (5 * index + 1) % 16;
      } else if (index < 48) {
        f = b ^ c ^ d;
        g = (3 * index + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * index) % 16;
      }
      const shifted = ((a + f + MD5_TABLE[index] + words[g]) >>> 0);
      const rotate = (shifted << MD5_SHIFTS[index]) | (shifted >>> (32 - MD5_SHIFTS[index]));
      a = d;
      d = c;
      c = b;
      b = (b + rotate) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return out;
}

