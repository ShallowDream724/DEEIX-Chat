import { useLayoutEffect, useRef, type RefObject } from "react";
import { TextInput, type TextInputProps } from "react-native";
import type { ComposerRecording } from "./use-composer-speech-actions";
import { useVoicePreview } from "./use-voice-preview";
import { insertVoiceText } from "./voice-draft";

type Props = TextInputProps & {
  field: RefObject<TextInput | null>;
  recording: ComposerRecording | null;
  tint: string;
  takeOver: (visible: string) => void;
};

export function SpeechDraftInput({ field, recording, tint, takeOver, ...input }: Props) {
  const text = useVoicePreview({
    active: Boolean(recording), segmentKey: recording?.id ?? null,
    snapshot: recording?.lastSnapshot ?? "", immediate: recording?.released,
  });
  const preview = recording && text ? insertVoiceText(recording, text) : undefined;
  const acquiredFocus = useRef(false);
  useLayoutEffect(() => {
    if (!recording || recording.fieldFocused || recording.keyboardVisible) return;
    acquiredFocus.current = true;
    // A focused native field supplies the caret, including when the soft keyboard started closed.
    field.current?.focus();
    return () => {
      if (acquiredFocus.current) field.current?.blur();
      acquiredFocus.current = false;
    };
  }, [field, recording]);
  return <TextInput {...input} ref={field} value={preview?.text ?? input.value}
    showSoftInputOnFocus={recording ? recording.keyboardVisible : undefined}
    cursorColor={recording ? tint : input.cursorColor}
    selectionColor={recording ? tint : input.selectionColor}
    selectionHandleColor={recording ? tint : input.selectionHandleColor}
    selection={preview ? { start: preview.caret, end: preview.caret } : input.selection}
    onPressIn={(event) => {
      if (recording) { acquiredFocus.current = false; takeOver(preview?.text ?? recording.base); }
      input.onPressIn?.(event);
    }}
    onChangeText={(next) => {
      if (recording) { acquiredFocus.current = false; takeOver(next); }
      else input.onChangeText?.(next);
    }}
    onSelectionChange={recording ? undefined : input.onSelectionChange} />;
}
