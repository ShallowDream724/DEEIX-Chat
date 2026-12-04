import { fieldData, fieldVarint, parseProto, ProtoWriter } from './proto';
import { connect, type Connection } from './socket';
import { IncompleteAudioError, REJECTED, hex, providerStatusError, send, type DirectIdentityPort, type DirectOptions, type DirectTransport } from './transport';

// Wire adapter for the Doubao input-method transport.
//
// Two planes: the gateway control plane speaks JSON text frames
// (`TaskStarted`, `SessionFinished`, `*Failed`), while audio is protobuf binary.
// The session lifecycle and payload shape mirror infra/speech/doubao.go.
const HOST = 'frontier-audio-ime-ws.doubao.com';
const ENDPOINT = `wss://${HOST}/ocean/api/v1/ws`;
const REGISTER = 'https://log-klink.zijieapi.com/service/2/device_register/';
const AID = '401734';
const TOKEN = 'OrnqKvSSrs';
const PROTOCOL = 'v2';
const USER_AGENT = 'com.bytedance.android.doubaoime/100406010 (Linux; U; Android 15; en_US; Pixel 8; Build/AP4A.250205.002; Cronet/TTNetVersion:94cf429a 2025-11-17 QuicVersion:1f89f732 2025-05-08)';
const OK = 20000000;
const READ_TIMEOUT_MS = 20_000;
const FINAL_TIMEOUT_MS = 25_000;
const FRAME_MS = 20;

type Control = { event?: string; status_code?: number };
type Outcome = { text: string } | { error: Error };

export type DoubaoOptions = DirectOptions & {
  identity: DirectIdentityPort;
  fetch?: typeof fetch;
};

type Result = { text?: string; index?: number; is_interim?: boolean; is_vad_finished?: boolean; stream_asr_finish?: boolean; extra?: { nonstream_result?: boolean } };

export async function createDoubaoTransport(options: DoubaoOptions): Promise<DirectTransport> {
  const deviceID = await resolveDevice(options);
  const sessionID = options.sessionID;
  const socket = await openSocket(deviceID, options.signal);

  let closed = false;
  let started = 0;
  let frameIndex = 0;
  let lastSnapshot = '';
  let outcome: Outcome | undefined;
  let resolveFinal!: (result: Outcome) => void;
  const final = new Promise<Outcome>((resolve) => { resolveFinal = resolve; });
  let finishing: Promise<string> | undefined;
  let tail: 'idle' | 'writing' | 'written' = 'idle';
  let pendingFinal: string | undefined;

  // Sentence buffers stay separate so a later correction only replaces its own
  // sentence; the aggregate is recomputed on demand.
  const sentences = new Map<number, string>();
  let current = '';
  let currentIndex: number | undefined;

  const emit = () => {
    const next = render();
    if (!next || next === lastSnapshot) return;
    lastSnapshot = next;
    transport.onSnapshot(next);
  };

  const settle = (result: Outcome) => {
    if (outcome) return;
    outcome = result;
    options.signal.removeEventListener('abort', close);
    resolveFinal(result);
    socket.close();
  };

  const interrupt = (error: Error) => {
    if (outcome) return;
    settle({ error });
    options.onInterrupted?.(error, render());
  };

  // Consumes both control events and audio frames until a terminal event.
  const receive = async () => {
    while (!outcome) {
      const inbound = await socket.receive(READ_TIMEOUT_MS);
      if (outcome) return;
      let control: Control;
      if (inbound.binary) {
        const fields = parseProto(inbound.bytes);
        const audio = fieldData(fields, 7);
        if (audio?.byteLength) update(audio);
        control = { event: new TextDecoder().decode(fieldData(fields, 4)), status_code: fieldVarint(fields, 5) };
      } else {
        control = inbound.event as Control;
      }
      if (control.event?.endsWith('Failed')) return interrupt(sessionError());
      if (control.event !== 'SessionFinished') continue;
      if (control.status_code !== OK) return interrupt(sessionError());
      if (tail === 'idle') return interrupt(new IncompleteAudioError());
      // A reply may arrive during either tail write. Only a fully written tail
      // can turn the reply into a successful transcript.
      const text = render();
      if (tail === 'written') settle({ text });
      else pendingFinal = text;
      return;
    }
  };

  function sessionError() {
    return new Error(started ? '语音识别未正常结束' : REJECTED);
  }

  function update(raw: Uint8Array) {
    let parsed: { results?: Result[] };
    try {
      parsed = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      throw new Error('语音服务返回了无法读取的结果');
    }
    const results = parsed.results ?? [];
    const indexed = results.some((result) => result.index !== undefined);
    if (!indexed) {
      // Without indices results[0] is the whole cumulative snapshot and later
      // entries are auxiliary candidates for older sentences.
      const first = results[0]?.text;
      if (!first) return;
      sentences.clear();
      current = first;
      currentIndex = undefined;
      emit();
      return;
    }
    for (const result of results) {
      if (!result.text || result.index === undefined) continue;
      if (finished(result)) {
        sentences.set(result.index, result.text);
        if (currentIndex === undefined || currentIndex === result.index) {
          current = '';
          currentIndex = undefined;
        }
      } else {
        current = result.text;
        currentIndex = result.index;
      }
    }
    emit();
  }

  function render() {
    if (!sentences.size) return current;
    const keys = [...sentences.keys()].sort((a, b) => a - b);
    return [...keys.map((key) => sentences.get(key)!), current].filter(Boolean).join('');
  }

  const transport: DirectTransport = {
    ready: Promise.resolve(),
    push(packet) {
      if (!packet.byteLength || closed) return;
      if (outcome && 'error' in outcome) throw outcome.error;
      if (finishing) return;
      // The first frame must carry the sender flag so the gateway routes it.
      const kind = frameIndex === 0 ? 1 : 3;
      const meta = metaJSON(started + frameIndex++ * FRAME_MS);
      try {
        socket.send(frame(sessionID, 'TaskRequest', { meta, audio: packet, kind }));
      } catch (error) {
        interrupt(error as Error);
      }
    },
    finish() {
      return finishing ??= finish();
    },
    close,
    onSnapshot: () => {},
  };

  try {
    // All gateway frames are protobuf. The first message primes the task slot
    // and is answered with StartTaskExpected, which is expected and ignored.
    await send(socket, frame(sessionID, 'StartTask', {}));
    await expect('TaskStarted');
    await send(socket, sessionFrame(sessionID, sessionPayload(deviceID)));
    await expect('SessionStarted');
    started = Date.now();
    if (options.signal.aborted) close();
    else {
      options.signal.addEventListener('abort', close, { once: true });
      void receive().catch(interrupt);
    }
  } catch (error) {
    close();
    throw error;
  }
  return transport;

  async function finish() {
    const timer = setTimeout(() => interrupt(new Error('等待语音转写超时')), FINAL_TIMEOUT_MS);
    void Promise.resolve().then(writeTail).catch(interrupt);
    try {
      const result = await final;
      if ('error' in result) throw result.error;
      return result.text;
    } finally {
      clearTimeout(timer);
      close();
    }
  }

  async function writeTail() {
    if (outcome) return;
    const meta = metaJSON(started + frameIndex * FRAME_MS);
    tail = 'writing';
    await socket.send(frame(sessionID, 'TaskRequest', { meta, kind: 9 }));
    if (outcome) return;
    await socket.send(finishFrame(sessionID, meta));
    tail = 'written';
    if (pendingFinal !== undefined) settle({ text: pendingFinal });
  }

  function close() {
    if (closed) return;
    closed = true;
    if (!outcome) settle({ error: new Error('录音已取消') });
  }

  async function expect(event: string) {
    for (let attempt = 0; attempt < 16; attempt++) {
      const inbound = await socket.receive(READ_TIMEOUT_MS);
      if (inbound.binary) {
        const f = parseProto(inbound.bytes);
        const name = new TextDecoder().decode(fieldData(f, 4));
        if (name === event) {
          if (fieldVarint(f, 5) !== OK) throw sessionError();
          return;
        }
        if (name.endsWith('Failed')) throw sessionError();
        continue;
      }
      const control = inbound.event as Control;
      if (control.event === event) {
        if (control.status_code !== OK) throw sessionError();
        return;
      }
      if (control.event?.endsWith('Failed') && control.status_code !== EXPECT_START_TASK) {
        throw sessionError();
      }
    }
    throw new Error('语音服务握手超时');
  }
}

// The gateway answers StartTask before StartTask only with this code.
const EXPECT_START_TASK = 40100003;

const finished = (result: Result) =>
  Boolean(result.extra?.nonstream_result) || Boolean(result.stream_asr_finish) || (result.is_interim === false && Boolean(result.is_vad_finished));

// StartTask is the only JSON frame. The gateway reads it as a plain-JSON
// control envelope and answers in protobuf.
function controlFrame(event: string) {
  return new TextEncoder().encode(JSON.stringify({ namespace: 'ASR', event, token: TOKEN }));
}

function sessionPayload(deviceID: string) {
  return JSON.stringify({
    audio_info: { channel: 1, format: 'speech_opus', sample_rate: 16000 },
    enable_punctuation: true,
    enable_speech_rejection: true,
    extra: { app_name: 'oime', cell_compress_rate: 8, did: deviceID, enable_asr_threepass: false, enable_asr_twopas: true, input_mode: 'stream' },
  });
}

function metaJSON(timestamp: number) {
  return `{"extra":{},"timestamp_ms":${timestamp}}`;
}

// All later frames are protobuf: 3 = namespace, 5 = method, 2 = token,
// 6 = JSON metadata or payload, 7 = packet, 8 = task id, 9 = frame kind.
// Field order mirrors the server adapter so captures stay diffable.
function frame(sessionID: string, method: string, options: { payload?: string; meta?: string; audio?: Uint8Array; kind?: number }) {
  const body = new ProtoWriter().string(3, 'ASR').string(5, method).string(8, sessionID);
  if (method !== 'TaskRequest') body.string(2, TOKEN);
  if (options.payload) body.string(6, options.payload);
  if (options.meta) body.string(6, options.meta);
  if (options.audio?.byteLength) body.bytes(7, options.audio);
  if (options.kind) body.varint(9, options.kind);
  return body.finish();
}

export const sessionFrame = (sessionID: string, payload: string) => frame(sessionID, 'StartSession', { payload });
export const finishFrame = (sessionID: string, meta: string) => frame(sessionID, 'FinishSession', { meta });
async function resolveDevice(options: DoubaoOptions) {
  const saved = await options.identity.load();
  if (saved?.deviceID) return saved.deviceID;
  const query = new URLSearchParams({
    aid: AID, app_name: 'oime', channel: 'official', version_code: '100406010', version_name: '1.4.6',
    manifest_version_code: '100406010', update_version_code: '100406010', package: 'com.bytedance.android.doubaoime',
    device_platform: 'android', os: 'android', os_api: '35', os_version: '15', device_type: 'Pixel 8',
    device_brand: 'google', device_model: 'Pixel 8', resolution: '1080*2400', dpi: '420', language: 'zh',
    timezone: '8', access: 'wifi', rom: 'AP4A.250205.002', rom_version: 'AP4A.250205.002', ssmix: 'a',
  });
  const cdid = options.sessionID;
  query.set('_rticket', String(Date.now()));
  query.set('cdid', cdid);
  query.set('ac', 'wifi');
  const header: Record<string, unknown> = Object.fromEntries(query);
  Object.assign(header, {
    device_id: 0, install_id: 0, cdid, openudid: hex(options.randomBytes(8)), clientudid: options.sessionID,
    region: 'CN', tz_name: 'Asia/Shanghai', tz_offset: 28800, sim_region: 'cn', carrier_region: 'cn',
    cpu_abi: 'arm64-v8a', build_serial: 'unknown', not_request_sender: 0, sig_hash: '', google_aid: '', mc: '', serial_number: '',
  });
  const doFetch = options.fetch ?? fetch;
  const response = await doFetch(`${REGISTER}?${query}`, {
    method: 'POST',
    headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/json' },
    body: JSON.stringify({ magic_tag: 'ss_app_log', header, _gen_time: Date.now() }),
    signal: options.signal,
  });
  if (!response.ok) throw providerStatusError(response.status, '语音服务未能签发设备编号');
  const body = await response.json() as { device_id_str?: string; device_id?: number };
  const deviceID = body.device_id_str || (body.device_id ? String(body.device_id) : '');
  if (!deviceID || deviceID === '0') throw new Error('语音服务没有签发设备编号');
  await options.identity.save({ deviceID });
  return deviceID;
}

async function openSocket(deviceID: string, signal: AbortSignal): Promise<Connection> {
  const url = new URL(ENDPOINT);
  url.searchParams.set('aid', AID);
  url.searchParams.set('device_id', deviceID);
  return connect({
    url: url.href,
    headers: { 'User-Agent': USER_AGENT, 'Proto-Version': PROTOCOL, 'X-Custom-Keepalive': 'true' },
    signal,
    openTimeout: 10_000,
  });
}

