import { createSpeechOpusEncoder, createSpeechOpusQueue, MAX_PENDING_SPEECH_SAMPLES, pcm16Frame, speechWav } from "@/features/chat/lib/speech-capture";
import { cancelSpeechSession, createSpeechSession, speechResourceURL, transcribeSpeech, type SpeechASRCapability, type SpeechSession } from "@/shared/api/speech";

type CloudSpeechError = "audioUnavailable" | "configurationChanged" | "durationLimit" | "network" | "interrupted" | "processingFailed" | "serviceUnavailable";

function serviceError(code?: string): CloudSpeechError {
  if (code === "speech.input_provider_changed") return "configurationChanged";
  if (code === "speech.duration_limit") return "durationLimit";
  if (code === "speech.unavailable") return "serviceUnavailable";
  return "processingFailed";
}

function requestError(error: unknown): CloudSpeechError {
  const code = error && typeof error === "object" && "errorCode" in error && typeof error.errorCode === "string" ? error.errorCode : undefined;
  return code?.startsWith("speech.") ? serviceError(code) : "network";
}

export function createSpeechCloudInput(options: {
  accessToken: string;
  providerID: string;
  draftID: string;
  requestID: string;
  signal: AbortSignal;
  active: () => boolean;
  onLimit: (remote: SpeechSession, capability: SpeechASRCapability) => void;
  onPartial: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (error: CloudSpeechError) => void;
}) {
  const { accessToken, providerID, draftID, requestID, signal, active, onError } = options;
  const pendingFrames: Float32Array[] = [];
  const wavFrames: Int16Array<ArrayBuffer>[] = [];
  let pendingSamples = 0;
  let writeFrame: ((frame: Float32Array) => void) | undefined;
  let remote: SpeechSession | undefined;
  let remoteFinished = false;
  let socket: WebSocket | undefined;
  let encoder: Awaited<ReturnType<typeof createSpeechOpusEncoder>> | undefined;
  let queue: ReturnType<typeof createSpeechOpusQueue> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const connect = async (session: SpeechSession, capability: SpeechASRCapability) => {
    if (!session.ws_url) { onError("serviceUnavailable"); return; }
    const url = new URL(speechResourceURL(session.ws_url));
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const connection = new WebSocket(url);
    socket = connection;
    let sequence = -1;
    const ready = new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      connection.onmessage = ({ data }) => {
        if (!active() || typeof data !== "string") return;
        let event: { type: string; session_id: string; sequence: number; text?: string; code?: string };
        try { event = JSON.parse(data); } catch { onError("network"); return; }
        if (event.session_id && event.session_id !== session.id) return;
        if (event.type === "ready") { signal.removeEventListener("abort", abort); resolve(); }
        if (event.type === "error") onError(serviceError(event.code));
        if (event.type === "transcript" && event.sequence > sequence) { sequence = event.sequence; options.onPartial(event.text ?? ""); }
        if (event.type === "final" && event.sequence >= sequence) {
          remoteFinished = true;
          options.onFinal(event.text ?? "");
        }
      };
      connection.onerror = () => onError("network");
      connection.onclose = () => onError("interrupted");
    });
    let sentBytes = 0;
    const maxBytes = Math.min(session.max_bytes || Infinity, capability.max_bytes || Infinity);
    const creatingEncoder = createSpeechOpusEncoder((packet) => {
      if (!active()) return;
      if (connection.bufferedAmount > 256 * 1024) { onError("network"); return; }
      sentBytes += packet.byteLength;
      if (sentBytes > maxBytes) { onError("audioUnavailable"); return; }
      try { connection.send(packet.slice().buffer); } catch { onError("network"); }
    }, () => onError("audioUnavailable"), signal).then((created) => {
      if (active()) encoder = created;
      else created.close();
      return created;
    });
    const [, initialized] = await Promise.all([ready, creatingEncoder]);
    if (!active()) return;
    const frames = createSpeechOpusQueue(initialized, () => onError("audioUnavailable"));
    queue = frames;
    writeFrame = (frame) => frames.push([frame]);
    frames.push(pendingFrames);
  };

  return {
    push(frame: Float32Array) {
      if (writeFrame) { writeFrame(frame); return; }
      pendingSamples += frame.length;
      if (pendingSamples > MAX_PENDING_SPEECH_SAMPLES) { onError("network"); return; }
      pendingFrames.push(frame);
    },
    trim(maxSamples: number) {
      while (pendingSamples > maxSamples) {
        const tail = pendingFrames.pop();
        if (!tail) break;
        pendingSamples -= tail.length;
        if (pendingSamples < maxSamples) {
          pendingFrames.push(tail.slice(0, maxSamples - pendingSamples));
          pendingSamples = maxSamples;
        }
      }
    },
    async open(capability: SpeechASRCapability, timeoutMS: number) {
      timer = setTimeout(() => onError("network"), timeoutMS);
      try {
        const session = await createSpeechSession(accessToken, providerID, draftID, signal, capability.streaming ? "opus" : "wav");
        if (!active()) { void cancelSpeechSession(accessToken, session.id).catch(() => {}); return; }
        remote = session;
        options.onLimit(session, capability);
        if (capability.streaming) await connect(session, capability);
        else {
          writeFrame = (frame) => wavFrames.push(pcm16Frame(frame));
          for (const frame of pendingFrames) writeFrame(frame);
        }
      } catch (error) { onError(requestError(error)); }
      finally {
        clearTimeout(timer);
        pendingFrames.length = 0;
        pendingSamples = 0;
      }
    },
    async finish(samples: number) {
      try {
        if (socket && encoder && queue) {
          await queue.drain();
          if (!active()) return;
          timer = setTimeout(() => onError("network"), 5000);
          await encoder.flush();
          if (active()) socket.send(JSON.stringify({ type: "finish" }));
        } else {
          timer = setTimeout(() => onError("network"), 60000);
          const audio = speechWav(wavFrames, samples);
          wavFrames.length = 0;
          const result = await transcribeSpeech(accessToken, providerID, draftID, requestID, audio, signal, remote);
          if (!active()) return;
          remoteFinished = true;
          options.onFinal(result.text);
        }
      } catch (error) { onError(requestError(error)); }
      finally { clearTimeout(timer); }
    },
    close(cancel: boolean) {
      clearTimeout(timer);
      if (cancel) { try { socket?.send(JSON.stringify({ type: "cancel" })); } catch {} }
      if (remote && !remoteFinished) void cancelSpeechSession(accessToken, remote.id).catch(() => {});
      if (socket) {
        socket.onmessage = socket.onerror = socket.onclose = null;
        try { socket.close(); } catch {}
      }
      queue?.close();
      try { encoder?.close(); } catch {}
      wavFrames.length = 0;
      pendingFrames.length = 0;
    },
  };
}
