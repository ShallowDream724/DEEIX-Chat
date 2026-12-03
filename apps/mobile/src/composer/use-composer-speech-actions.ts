import { useLayoutEffect, useRef, useState } from "react";
import type { useVoiceComposer } from "../media";
import { insertVoiceText, type VoiceInsertion } from "./voice-draft";
import type { VoiceHoldAction } from "./voice-hold-overlay";

type Mode = "hold" | "dictate";
export type ComposerRecording = VoiceInsertion & {
  id: number; scope: string; mode: Mode; released: boolean; lastSnapshot: string;
  keyboardVisible: boolean; fieldFocused: boolean;
};
type Options = {
  scope: string; enabled: boolean; draft: string; voice: ReturnType<typeof useVoiceComposer>;
  canStart: () => boolean;
  insertion: () => VoiceInsertion;
  keyboard: () => { keyboardVisible: boolean; fieldFocused: boolean };
  started: (mode: Mode) => void;
  commit: (next: string, caret: number, focus: boolean) => void;
  send: (text: string, current: () => boolean) => Promise<boolean>;
  notice: (text: string) => void;
};

export function useComposerSpeechActions(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const sequence = useRef(0);
  const owner = useRef<ComposerRecording | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [action, setAction] = useState<VoiceHoldAction>("send");
  const { voice, scope, enabled } = options;
  const attempt = owner.current?.scope === scope ? owner.current : null;

  function detach() {
    owner.current = null;
    setMode(null);
    setAction("send");
  }
  function cancel() {
    if (!owner.current) return;
    detach();
    latest.current.voice.cancel();
  }
  useLayoutEffect(() => {
    setMode(null);
    setAction("send");
    return () => {
      owner.current = null;
      latest.current.voice.cancel();
    };
  }, [scope, enabled]);
  useLayoutEffect(() => {
    const turn = owner.current;
    if (turn?.mode === "dictate" && turn.scope === scope && turn.base !== options.draft) cancel();
  }, [options.draft, scope]);

  function save(turn: ComposerRecording, words: string, edit: boolean) {
    const target = latest.current.insertion();
    if (!words || target.base !== turn.base) return;
    const { text, caret } = insertVoiceText(turn, words);
    latest.current.commit(text, caret, edit);
  }
  useLayoutEffect(() => {
    const turn = owner.current;
    if (!turn || turn.scope !== scope || turn.released || voice.status !== "idle") return;
    // A failed connection may already have delivered usable interim text.
    save(turn, turn.lastSnapshot, false);
    detach();
  }, [scope, voice.status]);

  function begin(kind: Mode) {
    const current = latest.current;
    if (owner.current || !current.enabled || !current.canStart() || current.voice.status !== "idle") return false;
    const target = current.insertion();
    if ((kind === "dictate") !== Boolean(target.base.length)) return false;
    const turn: ComposerRecording = { ...target, ...current.keyboard(), id: ++sequence.current, scope: current.scope,
      mode: kind, released: false, lastSnapshot: "" };
    // Recognition can retract text and fail in the same native event batch.
    // Keep the segment's last result even when React never paints that update.
    if (!current.voice.start((text) => { turn.lastSnapshot = text; })) return false;
    owner.current = turn;
    setMode(kind);
    setAction("send");
    current.started(kind);
    return true;
  }
  function finish(outcome: VoiceHoldAction) {
    const turn = owner.current;
    if (!turn || turn.released || turn.scope !== latest.current.scope) return;
    if (outcome === "cancel") { cancel(); return; }
    turn.released = true;
    setAction(outcome);
    const current = () => owner.current === turn && latest.current.scope === turn.scope;
    void latest.current.voice.finish({ silentIfPreparing: turn.mode === "dictate" }).then(async (text) => {
      if (!current()) return;
      if (turn.mode === "dictate" || outcome === "edit") {
        save(turn, text || turn.lastSnapshot, turn.mode === "hold");
      } else if (text) {
        const sent = await latest.current.send(text, current);
        if (!sent && current()) {
          const target = latest.current.insertion();
          const result = insertVoiceText({ base: target.base, range: { start: target.base.length, end: target.base.length } }, text);
          latest.current.commit(result.text, result.caret, false);
          latest.current.notice("语音未发送，转写已保留在草稿中");
        }
      } else if (turn.lastSnapshot) {
        save(turn, turn.lastSnapshot, false);
      }
    }).finally(() => { if (current()) detach(); });
  }
  function stopDictation() {
    if (owner.current?.mode !== "dictate" || owner.current.scope !== latest.current.scope) return false;
    finish("edit");
    return true;
  }
  useLayoutEffect(() => {
    if (voice.inputEnded && voice.status === "recording" && owner.current?.mode === "dictate") stopDictation();
  }, [voice.inputEnded, voice.status]);
  return { attempt, owner, mode: attempt ? mode : null, action, setAction, begin, finish, cancel, stopDictation };
}
