import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { TextInput, type TextInputProps } from "react-native";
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
  const [silentlyFocusedRecording, setSilentlyFocusedRecording] = useState<number>();
  const needsSilentFocus = recording && !recording.fieldFocused && !recording.keyboardVisible;
  useLayoutEffect(() => {
    handedOffRecording.current = null;
    if (!needsSilentFocus) return;
    acquiredFocus.current = true;
    // A focused native field supplies the caret, including when the soft keyboard started closed.
    field.current?.focus();
    return () => {
      if (acquiredFocus.current) field.current?.blur();
      acquiredFocus.current = false;
    };
  }, [field, recording?.id, needsSilentFocus]);
  function handOff(id: number) {
    if (handedOffRecording.current === id) return true;
    if (!takeOver(id)) return false;
    acquiredFocus.current = false;
    handedOffRecording.current = id;
    return true;
  }
  return <TextInput {...input} ref={field} value={preview?.text ?? input.value}
    showSoftInputOnFocus={needsSilentFocus && silentlyFocusedRecording !== recording.id ? false : input.showSoftInputOnFocus}
    cursorColor={recording ? tint : input.cursorColor}
    selectionColor={recording ? tint : input.selectionColor}
    selectionHandleColor={recording ? tint : input.selectionHandleColor}
    selection={selection}
    onFocus={(event) => {
      // Once native focus arrives without the keyboard, a direct tap can open it.
      if (needsSilentFocus) setSilentlyFocusedRecording(recording.id);
      input.onFocus?.(event);
    }}
    onPressIn={(event) => {
      if (recording && !handOff(recording.id)) return;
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
