import { useLayoutEffect, useRef, useState } from "react";
import type { useVoiceComposer } from "../media";
import type { DraftSelection } from "./draft-selection";
import { insertVoiceText, reviseVoiceText, type ReleasedVoiceDraft, type VoiceInsertion } from "./voice-draft";
import type { VoiceHoldAction } from "./voice-hold-overlay";

type Mode = "hold" | "dictate";
export type ComposerRecording = VoiceInsertion & {
  id: number; scope: string; mode: Mode; released: boolean; lastSnapshot: string;
  keyboardVisible: boolean; fieldFocused: boolean;
  releasedDraft?: ReleasedVoiceDraft;
  stoppedByKeyboard?: boolean;
};
type Options = {
  scope: string; enabled: boolean; draft: string; voice: ReturnType<typeof useVoiceComposer>;
  canStart: () => boolean;
  insertion: () => VoiceInsertion;
  keyboard: () => { keyboardVisible: boolean; fieldFocused: boolean };
  started: (mode: Mode) => void;
  commit: (next: string, selection: DraftSelection, focus: boolean) => void;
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
  const finishingDictation = Boolean(attempt?.releasedDraft);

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
  function discard() {
    const turn = owner.current;
    const current = latest.current;
    if (!turn || turn.releasedDraft || turn.scope !== current.scope) return false;
    cancel();
    if (turn.mode === "dictate" && current.insertion().base === turn.base) {
      // The editor may still have the preview's collapsed caret.
      current.commit(turn.base, turn.range, false);
    }
    return true;
  }
  function cancelFinishingDictation() {
    if (owner.current?.releasedDraft) cancel();
  }
  function takeOverDictation(id: number) {
    const turn = owner.current;
    if (turn?.id !== id || turn.mode !== "dictate" || turn.released) return false;
    cancel();
    return true;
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
    if (turn?.mode === "dictate" && turn.scope === scope && (turn.releasedDraft?.text ?? turn.base) !== options.draft) cancel();
  }, [options.draft, scope]);

  function save(turn: ComposerRecording, words: string, edit: boolean) {
    const target = latest.current.insertion();
    if (!words || target.base !== turn.base) return;
    const { text, caret } = insertVoiceText(turn, words);
    latest.current.commit(text, { start: caret, end: caret }, edit);
  }
  useLayoutEffect(() => {
    const turn = owner.current;
    if (!turn || turn.scope !== scope || turn.released || voice.status !== "idle") return;
    // A failed connection may already have delivered usable interim text.
    save(turn, turn.lastSnapshot, false);
    detach();
  }, [scope, voice.status]);

  function reviseReleasedDraft(turn: ComposerRecording, words: string) {
    const released = turn.releasedDraft;
    if (!released || released.words === words || owner.current !== turn || latest.current.scope !== turn.scope) return;
    const target = latest.current.insertion();
    if (target.base !== released.text) return;
    const { draft, selection } = reviseVoiceText(turn, released, words, target.range);
    turn.releasedDraft = draft;
    if (draft.text !== target.base) latest.current.commit(draft.text, selection, false);
  }

  function begin(kind: Mode) {
    const current = latest.current;
    if ((owner.current && !owner.current.releasedDraft) || !current.enabled || !current.canStart()) return false;
    const target = current.insertion();
    if ((kind === "dictate") !== Boolean(target.base.length)) return false;
    cancelFinishingDictation();
    const turn: ComposerRecording = { ...target, ...current.keyboard(), id: ++sequence.current, scope: current.scope,
      mode: kind, released: false, lastSnapshot: "" };
    // Recognition can retract text and fail in the same native event batch.
    // Keep the segment's last result even when React never paints that update.
    if (!current.voice.start((text) => {
      turn.lastSnapshot = text;
      reviseReleasedDraft(turn, text);
    })) return false;
    owner.current = turn;
    setMode(kind);
    setAction("send");
    current.started(kind);
    return true;
  }
  function finish(outcome: VoiceHoldAction) {
    const turn = owner.current;
    if (!turn || turn.released || turn.scope !== latest.current.scope) return;
    if (outcome === "cancel") { discard(); return; }
    turn.released = true;
    setAction(outcome);
    if (turn.mode === "dictate") {
      const target = latest.current.insertion();
      if (target.base !== turn.base) { cancel(); return; }
      const words = turn.lastSnapshot;
      const { text, caret } = insertVoiceText(turn, words);
      const selection = words ? { start: caret, end: caret } : target.range;
      turn.releasedDraft = { text, words, selection };
      if (words) latest.current.commit(text, selection, false);
      setMode(null);
    }
    const current = () => owner.current === turn && latest.current.scope === turn.scope;
    const dictation = turn.mode === "dictate";
    void latest.current.voice.finish({ silentIfPreparing: dictation, previewWhileTranscribing: dictation }).then(async (text) => {
      if (!current()) return;
      if (turn.releasedDraft) {
        reviseReleasedDraft(turn, text || turn.lastSnapshot);
      } else if (outcome === "edit") {
        save(turn, text || turn.lastSnapshot, true);
      } else if (text) {
        const sent = await latest.current.send(text, current);
        if (!sent && current()) {
          const target = latest.current.insertion();
          const result = insertVoiceText({ base: target.base, range: { start: target.base.length, end: target.base.length } }, text);
          latest.current.commit(result.text, { start: result.caret, end: result.caret }, false);
          latest.current.notice("语音未发送，转写已保留在草稿中");
        }
      } else if (turn.lastSnapshot) {
        save(turn, turn.lastSnapshot, false);
      }
    }).finally(() => { if (current()) detach(); });
  }
  function stopDictation(source?: "keyboard") {
    const turn = owner.current;
    if (turn?.mode !== "dictate" || turn.scope !== latest.current.scope) return false;
    if (turn.released) return source !== "keyboard" || Boolean(turn.stoppedByKeyboard);
    turn.stoppedByKeyboard = source === "keyboard";
    finish("edit");
    return true;
  }
  useLayoutEffect(() => {
    if (voice.inputEnded && voice.status === "recording" && owner.current?.mode === "dictate") stopDictation();
  }, [voice.inputEnded, voice.status]);
  return { attempt, owner, mode: attempt ? mode : null, finishingDictation, action, setAction,
    begin, finish, cancel, discard, cancelFinishingDictation, stopDictation, takeOverDictation };
}
