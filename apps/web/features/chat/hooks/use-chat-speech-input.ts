"use client";
import * as React from "react";
import { refreshSpeechCapabilities, useSpeechCapabilities } from "@/shared/hooks/use-speech-capabilities";
import { MAX_PENDING_SPEECH_SAMPLES, prepareSpeechCaptureContext, startSpeechCapture, supportsBrowserRecognitionTrack, supportsSpeechOpus, watchMicrophonePermission, type SpeechCapture } from "@/features/chat/lib/speech-capture";
import { createSpeechCloudInput } from "@/features/chat/lib/speech-cloud-input";
import { SpeechDraftSegment } from "@/features/chat/lib/speech-draft";
import { beginRecordingActivity } from "@/shared/lib/media-activity";
import type { SpeechASRCapability } from "@/shared/api/speech";
import { useOptionalAuthSession } from "@/shared/auth/auth-session-context";

type Recognition = {
  continuous: boolean; interimResults: boolean; lang: string;
  unspokenPunctuation?: boolean;
  onend: (() => void) | null; onstart: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: { results: { length: number; item: (index: number) => { isFinal: boolean; length: number; item: (index: number) => { transcript: string } } } }) => void) | null;
  start: (audioTrack?: MediaStreamTrack) => void; stop: () => void; abort?: () => void;
};
type RecognitionWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
export type SpeechInputStatus = "idle" | "starting" | "listening" | "transcribing";
export type SpeechInputErrorCode = "audioUnavailable" | "configurationChanged" | "durationLimit" | "interrupted" | "languageUnsupported" | "network" | "noSpeech" | "permissionDenied" | "processingFailed" | "serviceUnavailable" | "startFailed" | "unavailable";
type Session = {
  id: string; scope: string; controller: AbortController; segment: SpeechDraftSegment;
  userID: string; providerID: string;
  cancelled: boolean; stopping: boolean; failed: boolean; samples: number; maxSamples: number;
  capture?: SpeechCapture; captureTask?: Promise<void>; captureContext?: AudioContext; ready?: Promise<void>;
  cloud?: ReturnType<typeof createSpeechCloudInput>; recognition?: Recognition;
  activity?: ReturnType<typeof beginRecordingActivity>;
  finalize?: Promise<boolean>; completed: Promise<boolean>; resolveCompleted: (success: boolean) => void;
  draft: string; userEdited: boolean; persistDraft?: (draft: string) => void; disposers: (() => void)[];
};
const browserError: Record<string, SpeechInputErrorCode> = { "audio-capture": "audioUnavailable", "language-not-supported": "languageUnsupported", network: "network", "not-allowed": "permissionDenied", "service-not-allowed": "serviceUnavailable" };
const STARTUP_TIMEOUT_MS = 15000;
function recordingSamples(duration: number | undefined, capability?: SpeechASRCapability, bytes = capability?.max_bytes) {
  const durationSamples = Math.min(duration || 120000, capability?.max_duration_ms || Infinity) * 16;
  const wavSamples = bytes && !capability?.streaming ? (bytes - 44) / 2 : Infinity;
  return Math.max(1, Math.floor(Math.min(durationSamples, wavSamples)));
}
function release(session: Session) {
  session.activity?.stop();
  session.controller.abort();
  for (const dispose of session.disposers.splice(0)) dispose();
  try { session.capture?.cancel(); } catch {}
  if (session.captureContext?.state !== "closed") void session.captureContext?.close().catch(() => {});
  session.cloud?.close(session.cancelled);
  if (session.recognition) { session.recognition.onstart = null; session.recognition.onend = null; session.recognition.onresult = null; session.recognition.onerror = null; try { session.recognition.abort?.(); } catch {} }
}

export function useChatSpeechInput(params: {
  draft: string; scopeKey: string; language: string;
  onDraftChange: (value: string, selectionEnd?: number | null) => void; onError: (error: SpeechInputErrorCode) => void;
  placeholder: string;
  onDraftPersist?: (draft: string) => void;
  onResultCommitted?: (result: { scopeKey: string; sessionID: string; draft: string; selectionEnd: number }) => void;
}) {
  const latest = React.useRef(params); latest.current = params;
  const auth = useOptionalAuthSession();
  const token = auth?.accessToken ?? "";
  const userID = String(auth?.user?.publicID ?? auth?.user?.id ?? token);
  const userIDRef = React.useRef(userID); userIDRef.current = userID;
  const capabilities = useSpeechCapabilities();
  const providerID = capabilities.selected_input_provider ?? "";
  const capability = capabilities.asr.find((item) => item.id === providerID);
  const [browserSupported, setBrowserSupported] = React.useState(false);
  const [captureSupported, setCaptureSupported] = React.useState(false);
  const [opusSupported, setOpusSupported] = React.useState(false);
  const [status, setStatus] = React.useState<SpeechInputStatus>("idle");
  const [elapsedMS, setElapsedMS] = React.useState(0);
  const [maxDurationMS, setMaxDurationMS] = React.useState(120000);
  const sessionRef = React.useRef<Session | null>(null);
  const sendPendingRef = React.useRef<symbol | null>(null);
  const current = (session: Session) => sessionRef.current === session && !session.cancelled && latest.current.scopeKey === session.scope && userIDRef.current === session.userID;
  const update = (session: Session, text: string) => {
    if (!current(session)) return;
    session.userEdited = session.segment.reconcile(latest.current.draft) || session.userEdited;
    const next = session.segment.update(text);
    session.draft = next;
    latest.current = { ...latest.current, draft: next };
    latest.current.onDraftChange(next, session.segment.selectionEnd);
  };
  const complete = (session: Session, success: boolean) => {
    const visible = current(session);
    if (visible) {
      session.userEdited = session.segment.reconcile(latest.current.draft) || session.userEdited;
      session.draft = latest.current.draft;
    }
    session.persistDraft?.(session.draft);
    if (visible) sessionRef.current = null;
    session.failed ||= !success;
    session.resolveCompleted(success && !session.failed);
    release(session);
    if (visible) {
      setStatus("idle");
      const selectionEnd = session.segment.selectionEnd;
      if (success && !session.userEdited && selectionEnd !== null) latest.current.onResultCommitted?.({ scopeKey: session.scope, sessionID: session.id, draft: session.draft, selectionEnd });
    }
  };
  const fail = (session: Session, error: SpeechInputErrorCode) => {
    if (!current(session)) return;
    latest.current.onError(error); complete(session, false);
  };
  const cancel = React.useCallback((restore = true) => {
    sendPendingRef.current = null;
    const session = sessionRef.current;
    if (!session) return latest.current.draft;
    const visible = latest.current.scopeKey === session.scope && userIDRef.current === session.userID;
    if (visible) {
      session.segment.reconcile(latest.current.draft);
      session.draft = restore ? session.segment.cancel() : latest.current.draft;
    }
    session.cancelled = true;
    sessionRef.current = null;
    session.activity?.stop();
    session.resolveCompleted(false); release(session); setStatus("idle");
    if (visible && restore) { latest.current = { ...latest.current, draft: session.draft }; latest.current.onDraftChange(session.draft); }
    session.persistDraft?.(session.draft);
    return session.draft;
  }, []);

  const stop = async (): Promise<boolean> => {
    const session = sessionRef.current;
    if (!session) return true;
    if (!current(session)) { cancel(false); return false; }
    if (session.finalize) return session.finalize;
    session.persistDraft?.(latest.current.draft);
    session.stopping = true; setStatus("transcribing");
    const finalize = async () => {
      try {
        if (session.recognition) { session.recognition.stop(); await session.capture?.stop(); session.activity?.stop(); }
        else {
          if (!session.cloud || (!session.capture && session.samples === 0)) { fail(session, "noSpeech"); return false; }
          await session.captureTask;
          await session.capture?.stop(); session.activity?.stop();
          if (!current(session)) return session.completed;
          if (session.samples === 0) { fail(session, "noSpeech"); return false; }
          await session.ready;
          if (!current(session)) return session.completed;
          await session.cloud.finish(session.samples);
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { return await Promise.race([session.completed, new Promise<boolean>((resolve) => { timer = setTimeout(() => { fail(session, "network"); resolve(false); }, 20000); })]); }
        finally { clearTimeout(timer); }
      } catch {
        fail(session, "network");
        return session.completed;
      }
    };
    session.finalize = Promise.race([session.completed, finalize()]);
    return session.finalize;
  };
  const stopRef = React.useRef(stop); stopRef.current = stop;
  React.useEffect(() => {
    // Type assertion: lib.dom omits the browser's optional Web Speech constructors.
    const browser = window as RecognitionWindow;
    setBrowserSupported(window.isSecureContext && Boolean(browser.SpeechRecognition ?? browser.webkitSpeechRecognition));
    setCaptureSupported(window.isSecureContext && Boolean(navigator.mediaDevices && window.AudioWorkletNode));
    setOpusSupported(supportsSpeechOpus());
    return () => { cancel(false); };
  }, [cancel]);
  React.useEffect(() => { if (sessionRef.current?.scope !== params.scopeKey) cancel(false); }, [params.scopeKey, cancel]);
  React.useEffect(() => { if (sessionRef.current?.userID !== userID) cancel(false); }, [userID, cancel]);
  React.useEffect(() => {
    const session = sessionRef.current;
    if (session && session.scope === params.scopeKey) { session.userEdited = session.segment.reconcile(params.draft) || session.userEdited; session.draft = params.draft; }
  }, [params.draft, params.scopeKey]);
  React.useEffect(() => {
    const leaving = () => cancel(false);
    window.addEventListener("pagehide", leaving);
    window.addEventListener("beforeunload", leaving);
    return () => { window.removeEventListener("pagehide", leaving); window.removeEventListener("beforeunload", leaving); };
  }, [cancel]);

  const supported = providerID === "browser" ? browserSupported : Boolean(capability && captureSupported && (!capability.streaming || opusSupported));

  const applyLimit = (session: Session, maxSamples: number) => {
    session.maxSamples = maxSamples;
    setMaxDurationMS(maxSamples / 16);
    session.capture?.setMaxSamples(maxSamples);
    session.cloud?.trim(maxSamples);
    session.samples = Math.min(session.samples, maxSamples);
    if (session.samples >= maxSamples && !session.stopping) {
      setElapsedMS(maxSamples / 16);
      void stopRef.current();
    }
  };

  const beginCapture = (session: Session, browserTrack = false) => {
    const initialLimit = session.maxSamples;
    session.captureTask = startSpeechCapture({
      context: session.captureContext, signal: session.controller.signal, maxSamples: initialLimit, keepTrackUntilCancel: browserTrack,
      onFrame: (data, bands) => {
        if (!current(session) || session.samples >= session.maxSamples) return;
        const frame = data.length > session.maxSamples - session.samples ? data.subarray(0, session.maxSamples - session.samples) : data;
        session.samples += frame.length;
        let squared = 0; for (const value of frame) squared += value * value;
        session.activity?.publishLevel(Math.min(1, Math.sqrt(squared / frame.length) * 4), bands);
        if (session.samples % 3200 < frame.length) setElapsedMS(session.samples / 16);
        session.cloud?.push(frame);
      },
      onLimit: () => { if (current(session)) { setElapsedMS(session.maxSamples / 16); void stopRef.current(); } },
      onError: (error) => fail(session, error),
    }).then((capture) => {
      if (!current(session)) { capture.cancel(); return; }
      session.capture = capture;
      if (initialLimit !== session.maxSamples) capture.setMaxSamples(session.maxSamples);
      if (!browserTrack && !session.stopping) setStatus("listening");
    }, (error: unknown) => {
      const name = error instanceof DOMException ? error.name : "";
      fail(session, name === "NotAllowedError" || name === "SecurityError" ? "permissionDenied" : name === "NotFoundError" || name === "NotReadableError" ? "audioUnavailable" : "startFailed");
    });
    return session.captureTask;
  };

  const beginCloudCapture = (session: Session) => {
    session.cloud = createSpeechCloudInput({
      accessToken: token, providerID: session.providerID, draftID: session.scope, requestID: session.id, signal: session.controller.signal,
      active: () => current(session),
      onLimit: (remote, capability) => {
        const remoteLimit = recordingSamples(remote.max_duration_ms || Infinity, capability, remote.max_bytes);
        applyLimit(session, Math.min(session.maxSamples, remoteLimit));
      },
      onPartial: (text) => update(session, text),
      onFinal: (text) => {
        if (!text.trim()) { fail(session, "noSpeech"); return; }
        update(session, text);
        complete(session, true);
      },
      onError: (error) => fail(session, error),
    });
    return beginCapture(session);
  };

  const start = async (insertionIndex = latest.current.draft.length) => {
    if (sessionRef.current || sendPendingRef.current) return;
    if (!browserSupported && !captureSupported) { latest.current.onError("unavailable"); return; }
    let resolveCompleted: (success: boolean) => void = () => {};
    const completed = new Promise<boolean>((resolve) => { resolveCompleted = resolve; });
    const maxSamples = recordingSamples(capabilities.max_recording_duration_ms, capability);
    const session: Session = { id: crypto.randomUUID(), scope: latest.current.scopeKey, userID, providerID, controller: new AbortController(), segment: new SpeechDraftSegment(latest.current.draft, insertionIndex), draft: latest.current.draft, userEdited: false, persistDraft: latest.current.onDraftPersist, disposers: [], cancelled: false, stopping: false, failed: false, samples: 0, maxSamples, completed, resolveCompleted };
    sessionRef.current = session; setElapsedMS(0); setMaxDurationMS(maxSamples / 16); setStatus("starting");
    session.activity = beginRecordingActivity(session.id);
    const initialize = async () => {
      // Capture known cloud input in the gesture while rechecking the selected destination.
      if (captureSupported) session.captureContext = prepareSpeechCaptureContext();
      if (providerID !== "browser" && capability && supported) {
        session.maxSamples = MAX_PENDING_SPEECH_SAMPLES;
        void beginCloudCapture(session);
      }
      const timeout = setTimeout(() => fail(session, "network"), STARTUP_TIMEOUT_MS);
      session.disposers.push(() => clearTimeout(timeout));
      const fresh = await refreshSpeechCapabilities(token, auth?.user?.publicID || token).catch(() => { fail(session, "network"); return undefined; }).finally(() => clearTimeout(timeout));
      if (!fresh || !current(session)) return;
      const freshProviderID = fresh.selected_input_provider ?? "";
      const freshCapability = fresh.asr.find((item) => item.id === freshProviderID);
      if (session.captureTask && freshProviderID !== session.providerID) { fail(session, "configurationChanged"); return; }
      if (!freshProviderID || (freshProviderID === "browser" ? !browserSupported : !freshCapability || !captureSupported || (freshCapability.streaming && !opusSupported))) { fail(session, "unavailable"); return; }
      session.providerID = freshProviderID;
      applyLimit(session, recordingSamples(fresh.max_recording_duration_ms, freshCapability));
      if (freshProviderID === "browser") {
        let browserTrack: MediaStreamTrack | undefined;
        if (captureSupported && supportsBrowserRecognitionTrack()) {
          await beginCapture(session, true);
          if (!current(session)) return;
          browserTrack = session.capture?.track;
        } else {
          if (session.captureContext?.state !== "closed") void session.captureContext?.close().catch(() => {});
          session.captureContext = undefined;
          void watchMicrophonePermission(session.controller.signal, () => fail(session, "permissionDenied"));
        }
        // Type assertion: lib.dom omits the browser's optional Web Speech constructors.
        const browser = window as RecognitionWindow;
        const Constructor = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
        if (!Constructor) throw new Error("unavailable");
        let started: number | null = null;
        let prefix = ""; let lastText = ""; let emptyRestarts = 0;
        const startRecognition = () => {
          if (!current(session) || session.stopping) return;
          const recognition = new Constructor(); session.recognition = recognition;
          recognition.continuous = true; recognition.interimResults = true; recognition.lang = latest.current.language;
          if ("unspokenPunctuation" in recognition) recognition.unspokenPunctuation = true;
          recognition.onstart = () => { if (current(session) && !session.stopping) { started ??= performance.now(); setStatus("listening"); } };
          recognition.onresult = (event) => {
            if (!current(session) || session.recognition !== recognition) return;
            const pieces: string[] = [];
            for (let i = 0; i < event.results.length; i++) { const result = event.results.item(i); if (result.length) pieces.push(result.item(0).transcript); }
            lastText = pieces.join(" ").trim(); update(session, [prefix, lastText].filter(Boolean).join(" "));
          };
          recognition.onerror = ({ error }) => {
            if (!current(session) || session.recognition !== recognition) return;
            if (error === "aborted" && !session.stopping) fail(session, "interrupted");
            else if (error !== "no-speech" && error !== "aborted") fail(session, browserError[error] ?? "processingFailed");
          };
          recognition.onend = () => {
            if (!current(session) || session.recognition !== recognition) return;
            if (session.stopping) { if ((prefix + lastText).trim()) complete(session, true); else fail(session, "noSpeech"); return; }
            if (lastText) { prefix = [prefix, lastText].filter(Boolean).join(" "); lastText = ""; emptyRestarts = 0; }
            else if (++emptyRestarts > 2) { fail(session, "noSpeech"); return; }
            startRecognition();
          };
          try { if (browserTrack) recognition.start(browserTrack); else recognition.start(); }
          catch (error) {
            if (!browserTrack || !(error instanceof TypeError || (error instanceof DOMException && error.name === "NotSupportedError"))) throw error;
            // A known unsupported overload must release its only track before asking the native service to capture.
            session.capture?.cancel(); session.capture = undefined; session.captureContext = undefined; browserTrack = undefined; session.samples = 0;
            session.activity?.stop(); session.activity = beginRecordingActivity(session.id); setElapsedMS(0);
            void watchMicrophonePermission(session.controller.signal, () => fail(session, "permissionDenied"));
            recognition.start();
          }
        };
        startRecognition();
        const timer = setInterval(() => {
          if (!current(session)) { clearInterval(timer); return; }
          const duration = session.maxSamples / 16;
          const elapsed = browserTrack ? session.samples / 16 : started === null ? 0 : Math.min(duration, performance.now() - started); setElapsedMS(elapsed);
          if (elapsed >= duration) { clearInterval(timer); void stopRef.current(); }
        }, 200);
        session.disposers.push(() => clearInterval(timer));
      } else if (freshCapability) {
        await (session.captureTask ?? beginCloudCapture(session));
        if (!current(session)) return;
        await session.cloud?.open(freshCapability, Math.max(1, STARTUP_TIMEOUT_MS - session.samples / 16));
      }
    };
    session.ready = initialize().catch((error: unknown) => fail(session, error instanceof DOMException && error.name === "NotAllowedError" ? "permissionDenied" : "startFailed"));
    await Promise.race([session.ready, session.completed]);
  };
  const finishAndSend = async (send: (finalDraft: string) => void | Promise<void>) => {
    if (sendPendingRef.current) return;
    const pending = Symbol();
    sendPendingRef.current = pending;
    const scope = latest.current.scopeKey;
    const user = userIDRef.current;
    const ownsDraft = () => sendPendingRef.current === pending && scope === latest.current.scopeKey && user === userIDRef.current;
    try {
      const success = await stopRef.current();
      if (!success || !ownsDraft()) return;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (ownsDraft()) await send(latest.current.draft);
    } finally { if (sendPendingRef.current === pending) sendPendingRef.current = null; }
  };
  const interruptForEditing = (draft = latest.current.draft) => {
    latest.current = { ...latest.current, draft };
    cancel(false);
  };
  return { supported, status, active: status !== "idle", elapsedMS, maxDurationMS, remainingMS: Math.max(0, maxDurationMS - elapsedMS), start, stop, cancel: () => cancel(), finishAndSend, interruptForEditing,
    toggle: () => { if (sessionRef.current) void stopRef.current(); else void start(); },
    placeholder: params.placeholder };
}
