import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createECDH, randomBytes as nodeRandomBytes } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Connection reuse is the riskiest optimisation in the WeType channel: a wrong
// call either leaks a socket or, worse, silently reuses one for the wrong
// account. These tests drive the real adapter against a fake peer that speaks
// the real handshake, so the assertions are about behaviour, not internals.

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export * from './wetype'; export * from './socket'; export * from './warm-pool'; export { snappyDecode } from './snappy';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
});
const api = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

const BOOT_KEY = Buffer.from('D4Y5U3Y2M0C0T7N4P1P7O2N6E1I2Y1U6', 'ascii');
const text = (bytes) => Buffer.from(bytes).toString('utf8');

// --- protobuf reader/writer, independent of the adapter's own implementation ---
function readVarint(input, start) {
  let value = 0;
  let shift = 0;
  let index = start;
  for (;;) {
    const byte = input[index++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, next: index };
    shift += 7;
  }
}
function parse(input) {
  const fields = [];
  let index = 0;
  while (index < input.length) {
    const tag = readVarint(input, index);
    index = tag.next;
    const number = Math.floor(tag.value / 8);
    const wire = tag.value & 7;
    if (wire === 0) {
      const value = readVarint(input, index);
      index = value.next;
      fields.push({ number, value: value.value });
    } else {
      const length = readVarint(input, index);
      index = length.next;
      fields.push({ number, data: input.subarray(index, index + length.value) });
      index += length.value;
    }
  }
  return fields;
}
const all = (fields, number) => fields.filter((field) => field.number === number).map((field) => field.data);
const one = (fields, number) => all(fields, number)[0];
function varintBytes(value) {
  const out = [];
  let rest = BigInt(value);
  while (rest >= 0x80n) {
    out.push(Number((rest & 0x7fn) | 0x80n));
    rest >>= 7n;
  }
  out.push(Number(rest));
  return Buffer.from(out);
}
function field(number, wire, payload) {
  return Buffer.concat([varintBytes((number << 3) | wire), payload]);
}
/** Length-delimited field: the length prefix must be the payload's own length. */
function len(number, bytes) {
  return field(number, 2, Buffer.concat([varintBytes(bytes.length), Buffer.from(bytes)]));
}
/** Length-delimited field holding a nested message. */
function nested(number, message) {
  return len(number, message);
}
function pair(name, value) {
  return Buffer.concat([len(1, Buffer.from(name, 'utf8')), len(2, Buffer.from(value, 'utf8'))]);
}

// --- fake peer ------------------------------------------------------------
// A genuine ECDH per connection, so a reused connection carries a secret only
// the peer knows: if the adapter failed to re-handshake after reconnecting, the
// decrypt below would fail instead of quietly passing.
const peer = { connections: [], paths: [], batches: [], frames: [], gate: undefined, firstVoice: undefined, dieNext: false, shared: undefined, issuedUin: 123 };

function fakePeer() {
  const socket = {
    readyState: 1,
    closed: false,
    binaryType: 'arraybuffer',
    onopen: undefined,
    onmessage: undefined,
    onerror: undefined,
    onclose: undefined,
    send(payload) {
      if (socket.closed) throw new Error('语音连接已中断');
      respond(socket, new Uint8Array(payload));
    },
    close() {
      if (socket.closed) return;
      socket.closed = true;
      socket.readyState = 3;
      socket.onclose?.({});
    },
    deliver(bytes) {
      const copy = Buffer.from(bytes);
      queueMicrotask(() => socket.onmessage?.({ data: copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) }));
    },
    /**
     * Reply envelope: field 2 is the status, field 5 the payload body, and any
     * other length-delimited field is a header pair (field 3 here).
     */
    reply(body, status = 200) {
      const inner = Buffer.concat([
        field(2, 0, varintBytes(status)),
        len(5, body),
        nested(3, pair('Content-Type', 'application/octet-stream')),
      ]);
      socket.deliver(nested(4, inner));
    },
  };
  peer.connections.push(socket);
  return socket;
}

function respond(socket, message) {
  const envelope = parse(message);
  socket.firstTask ??= envelope.find(field => field.number === 3)?.value;
  const inner = parse(one(envelope, 5));
  const path = text(one(inner, 3) ?? Buffer.alloc(0));
  const headers = new Map(all(inner, 5).map((bytes) => {
    const parsed = parse(bytes);
    return [text(one(parsed, 1) ?? Buffer.alloc(0)), text(one(parsed, 2) ?? Buffer.alloc(0))];
  }));
  const body = one(inner, 6) ?? Buffer.alloc(0);
  const command = headers.get('Kb-CmdId');
  peer.paths.push(command ? `${path}#${command}` : path);

  if (path === '/timestamp') return socket.reply(Buffer.alloc(0));
  if (path === '/oauth_pubkey_v2') {
    const request = parse(decrypt(BOOT_KEY, body));
    const clientPublic = text(one(request, 1));
    const savedUin = request.find((field) => field.number === 5)?.value;
    socket.validUin = savedUin === undefined || savedUin === peer.issuedUin;
    const serverKey = createECDH('secp128r1');
    serverKey.generateKeys();
    peer.shared = Buffer.from(serverKey.computeSecret(Buffer.from(clientPublic, 'hex')).toString('hex').toUpperCase(), 'ascii');
    const reply = Buffer.concat([
      len(2, Buffer.from(serverKey.getPublicKey('hex', 'uncompressed').toUpperCase(), 'ascii')),
      len(4, Buffer.from('token-1', 'ascii')),
    ]);
    return socket.reply(encrypt(BOOT_KEY, reply));
  }
  if (path === '/gen_uin_v2') return socket.reply(encrypt(peer.shared, field(2, 0, varintBytes(peer.issuedUin))));
  if (command === '8074') {
    const valid = socket.validUin && headers.get('Kb-Uin') === String(peer.issuedUin);
    return socket.reply(Buffer.alloc(0), valid ? 200 : 400);
  }
  if (command === '4548') {
    // Decrypting proves the request was rebuilt with the current secret. The
    // body is snappy-compressed and wrapped in field 1, as the wire requires.
    const outer = parse(api.snappyDecode(decrypt(peer.shared, body)));
    const payload = parse(one(outer, 1) ?? Buffer.alloc(0));
    const audio = Buffer.from(one(payload, 4) ?? Buffer.alloc(0));
    peer.batches.push(audio.length);
    let offset = audio.subarray(0, 13).toString() === '#!OPUS_RAW_V1' ? 16 : 0;
    while (offset + 2 <= audio.length) {
      const size = audio.readUInt16LE(offset); offset += 2;
      peer.frames.push(audio[offset]); offset += size;
    }
    const spoken = Buffer.from('这一段的文字', 'utf8');
    const result = Buffer.concat([len(4, spoken), len(14, spoken)]);
    if (peer.gate) {
      const gate = peer.gate; peer.gate = undefined;
      peer.firstVoice?.();
      return void gate.then(() => socket.reply(encrypt(peer.shared, nested(1, result))));
    }
    return socket.reply(encrypt(peer.shared, nested(1, result)));
  }
  throw new Error(`unexpected path ${path}`);
}

// ECB with PKCS#7, mirroring what the adapter requires.
function encrypt(key, input) {
  const pad = 16 - (input.length % 16);
  const cipher = createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(Buffer.concat([input, Buffer.alloc(pad, pad)])), cipher.final()]);
}
function decrypt(key, input) {
  const decipher = createDecipheriv(`aes-${key.length * 8}-ecb`, key, null);
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(input), decipher.final()]);
  return plain.subarray(0, plain.length - plain.at(-1));
}

api.setSocketFactory(fakePeer);

test.beforeEach(() => {
  peer.connections.length = 0;
  peer.paths.length = 0;
  peer.batches.length = 0;
  peer.frames.length = 0;
  peer.gate = undefined;
  peer.firstVoice = undefined;
  peer.shared = undefined;
  peer.dieNext = false;
  peer.issuedUin = 123;
  api.clearWarmed();
});
test.after(() => api.setSocketFactory(undefined));

const identity = () => {
  let stored;
  return {
    load: async () => stored,
    save: async (next) => { stored = next; },
    reject: async () => { stored = undefined; return true; },
  };
};

async function open(scope, identityPort = identity()) {
  const promise = api.createWetypeTransport({
    sessionID: crypto.randomUUID(),
    signal: new AbortController().signal,
    randomBytes: nodeRandomBytes,
    identity: identityPort,
    scope,
  });
  // The socket factory runs inside the adapter, but only after an await, so the
  // connection appears on a later tick than the call.
  await new Promise((resolve) => setImmediate(resolve));
  if (peer.dieNext) {
    const socket = peer.connections.at(-1);
    peer.dieNext = false;
    socket.send = () => { throw new Error('语音连接已中断'); };
  }
  const transport = await promise;
  return transport;
}

async function speak(transport) {
  for (let index = 0; index < 6; index++) transport.push(Uint8Array.from([index, 1, 2, 3]));
}

const handshakes = () => peer.paths.filter((path) => !path.includes('#4548')).length;

test('WeType opens a new connection using the full persisted UIN', async () => {
  peer.issuedUin = 2 ** 40 + 123;
  const identityPort = identity();
  const first = await open('large-uin', identityPort);
  first.close();
  assert.equal((await identityPort.load()).uin, String(peer.issuedUin));

  peer.paths.length = 0;
  const second = await open('large-uin', identityPort);
  second.close();
  assert.equal(peer.connections.length, 2);
  assert.deepEqual(peer.paths, ['/timestamp#0', '/oauth_pubkey_v2', '/api_v2#8074']);
});

test('WeType sends thirteen frames in order while an upload is in flight', async () => {
  const transport = await open('ordered-frames');
  const gate = Promise.withResolvers();
  const sent = Promise.withResolvers();
  peer.gate = gate.promise;
  peer.firstVoice = sent.resolve;
  for (let i = 1; i <= 7; i++) transport.push(Uint8Array.of(i));
  await sent.promise;
  for (let i = 8; i <= 13; i++) transport.push(Uint8Array.of(i));
  gate.resolve();
  await transport.finish();
  assert.deepEqual(peer.frames, Array.from({ length: 13 }, (_, i) => i + 1));
});

test('a clean finish warms the connection so the next attempt skips the handshake', async () => {
  const first = await open('acct-a');
  await speak(first);
  assert.equal(await first.finish(), '这一段的文字');
  assert.ok(handshakes() >= 3, `cold attempt handshakes: ${peer.paths.join(',')}`);

  peer.paths.length = 0;
  const second = await open('acct-a');
  console.log('DBG connections', peer.connections.length, 'paths', peer.paths.join(','));
  assert.equal(peer.connections.length, 1, 'no new socket was opened');
  assert.deepEqual(peer.paths, [], 'the warm attempt issued no request yet');

  await speak(second);
  const result = await second.finish();
  assert.equal(result, '这一段的文字');
  // One batch from the six frames plus the end request, and no handshake at all.
  assert.deepEqual(peer.paths, ['/api_v2#4548', '/api_v2#4548'], 'only voice batches, no handshake');
});

test('a warmed socket that died while idle is replaced before submitting audio', async () => {
  const first = await open('acct-a');
  await speak(first);
  await first.finish();

  const second = await open('acct-a');
  assert.equal(peer.connections.length, 1, 'reused the warm socket');
  peer.connections.at(-1).close();
  peer.batches.length = 0;
  await speak(second);
  assert.equal(await second.finish(), '这一段的文字');

  assert.equal(peer.connections.length, 2, 'reconnected exactly once');
  assert.equal(peer.connections[1].firstTask, peer.connections[0].firstTask,
    'the replacement socket starts its own request sequence');
  assert.ok(peer.paths.includes('/oauth_pubkey_v2'), 'the new connection handshook');
  assert.equal(peer.batches.filter((length) => length > 0).length, 1);
});

test('a warmed socket that drops after a submission attempt does not send the batch again', async () => {
  const first = await open('acct-a');
  await speak(first);
  await first.finish();

  const second = await open('acct-a');
  const socket = peer.connections.at(-1);
  let attempts = 0;
  socket.send = () => {
    attempts++;
    socket.close();
  };
  await speak(second);
  await assert.rejects(second.finish(), { message: '语音连接已中断' });

  assert.equal(attempts, 1);
  assert.equal(peer.connections.length, 1);
});

test('a cancel closes the socket instead of warming it', async () => {
  const first = await open('acct-a');
  await speak(first);
  await first.finish();
  assert.equal(peer.connections.length, 1);

  const cancelled = await open('acct-a');
  assert.equal(peer.connections.length, 1, 'cancel reused the warm socket');
  cancelled.close();

  await open('acct-a');
  assert.equal(peer.connections.length, 2, 'nothing was warmed, so a new socket opened');
});

test('another account does not borrow the warm connection', async () => {
  const first = await open('site|a');
  await speak(first);
  await first.finish();
  const held = peer.connections.at(-1);

  await open('site|b');
  assert.equal(peer.connections.length, 2, 'a new socket was opened for the other account');
  assert.ok(held.closed, 'the unborrowed socket was closed');
});

test('one slot means returning to the previous account opens a fresh socket', async () => {
  const a = await open('site|a');
  await speak(a);
  await a.finish();
  const b = await open('site|b');
  await speak(b);
  await b.finish();
  await open('site|a');
  assert.equal(peer.connections.length, 3);
});

test('clearing the pool closes the held socket', async () => {
  const transport = await open('acct-a');
  await speak(transport);
  await transport.finish();
  const held = peer.connections.at(-1);
  api.clearWarmed();
  assert.ok(held.closed);
});
