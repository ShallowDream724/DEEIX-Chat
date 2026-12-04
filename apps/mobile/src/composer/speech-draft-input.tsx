import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { TextInput, type TextInputProps } from "react-native";
import { hasNativeDictationEditor, setNativeDictationEditorMode } from "./composer-keyboard";
import type { ComposerRecording } from "./use-composer-speech-actions";
import { useVoicePreview } from "./use-voice-preview";
import { insertVoiceText } from "./voice-draft";

type Props = TextInputProps & {
  field: RefObject<TextInput | null>;
  recording: ComposerRecording | null;
  tint: string;
  takeOver: (id: number) => boolean;
};

export function SpeechDraftInput({ field, recording, tint, takeOver, ...input }: Props) {
  const text = useVoicePreview({
    active: Boolean(recording), segmentKey: recording?.id ?? null,
    snapshot: recording?.lastSnapshot ?? "",
  });
  const preview = recording && text ? insertVoiceText(recording, text) : undefined;
  const selection = preview ? { start: preview.caret, end: preview.caret } : input.selection;
  const acquiredFocus = useRef(false);
  const handedOffRecording = useRef<number | null>(null);
  const reopenKeyboard = useRef(false);
  const recordingID = recording?.id;
  const suppressKeyboard = !hasNativeDictationEditor && Boolean(recording && !recording.keyboardVisible);
  const needsSilentFocus = suppressKeyboard && !recording?.fieldFocused;
  useLayoutEffect(() => {
    handedOffRecording.current = null;
  }, [recordingID]);
  useEffect(() => {
    const editor = field.current;
    if (!hasNativeDictationEditor || recordingID === undefined || !editor) return;
    setNativeDictationEditorMode(editor, recordingID, "recording");
    return () => {
      setNativeDictationEditorMode(editor, recordingID, reopenKeyboard.current ? "editing" : "normal");
      reopenKeyboard.current = false;
    };
  }, [field, recordingID]);
  useEffect(() => {
    if (!needsSilentFocus) return;
    acquiredFocus.current = true;
    // Apply the input's keyboard policy before asking the native field to focus.
    field.current?.focus();
    return () => {
      if (acquiredFocus.current) field.current?.blur();
      acquiredFocus.current = false;
    };
  }, [field, recordingID, needsSilentFocus]);
  useEffect(() => {
    if (hasNativeDictationEditor || recording || !reopenKeyboard.current) return;
    const editor = field.current;
    if (editor?.isFocused()) {
      // Wait for native blur before requesting focus again on an already-focused editor.
      editor.blur();
      return;
    }
    reopenKeyboard.current = false;
    editor?.focus();
  }, [field, recording]);
  function handOff(id: number) {
    if (handedOffRecording.current === id) return true;
    if (!takeOver(id)) return false;
    acquiredFocus.current = false;
    handedOffRecording.current = id;
    return true;
  }
  return <TextInput {...input} ref={field} value={preview?.text ?? input.value}
    showSoftInputOnFocus={suppressKeyboard ? false : input.showSoftInputOnFocus}
    cursorColor={recording ? tint : input.cursorColor}
    selectionColor={recording ? tint : input.selectionColor}
    selectionHandleColor={recording ? tint : input.selectionHandleColor}
    selection={selection}
    onBlur={(event) => {
      input.onBlur?.(event);
      if (!hasNativeDictationEditor && !recording && reopenKeyboard.current) {
        reopenKeyboard.current = false;
        field.current?.focus();
      }
    }}
    onPressIn={(event) => {
      if (recording) {
        const shouldReopen = (hasNativeDictationEditor || suppressKeyboard) && input.showSoftInputOnFocus !== false;
        if (shouldReopen) reopenKeyboard.current = true;
        if (!handOff(recording.id)) {
          if (shouldReopen) reopenKeyboard.current = false;
          return;
        }
      }
      if (preview) input.onChangeText?.(preview.text);
      input.onPressIn?.(event);
    }}
    onChangeText={(next) => {
      if (next === (preview?.text ?? input.value)) return;
      if (recording && !handOff(recording.id)) return;
      input.onChangeText?.(next);
    }}
    onSelectionChange={(event) => {
      if (recording) {
        // Android can deliver a tap's native caret change before React commits the handoff.
        if (handedOffRecording.current !== recording.id) return;
        const next = event.nativeEvent.selection;
        if (selection && next.start === selection.start && next.end === selection.end) return;
      }
      input.onSelectionChange?.(event);
    }} />;
}
