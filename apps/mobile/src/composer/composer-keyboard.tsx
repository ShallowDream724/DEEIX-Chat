import { requireNativeView, requireOptionalNativeModule } from "expo";
import { findNodeHandle, Platform, View, type NativeSyntheticEvent, type TextInput, type ViewProps } from "react-native";

type KeyboardScopeProps = ViewProps & {
  expanded?: boolean;
  submitWithEnter: boolean;
  onKeyboardSubmit: (event: NativeSyntheticEvent<{ text: string }>) => void;
};

type DictationEditorMode = "recording" | "normal" | "editing";
type NativeKeyboardModule = { setDictationEditorMode?: (inputTag: number, recordingID: number, mode: DictationEditorMode) => Promise<void> };

const nativeKeyboard = Platform.OS === "android" ? requireOptionalNativeModule<NativeKeyboardModule>("DeeixComposerKeyboard") : null;
export const hasNativeComposerKeyboard = Boolean(nativeKeyboard);
export const hasNativeDictationEditor = Boolean(nativeKeyboard?.setDictationEditorMode);
const NativeKeyboardScope = hasNativeComposerKeyboard ? requireNativeView<KeyboardScopeProps>("DeeixComposerKeyboard") : null;

export function setNativeDictationEditorMode(input: TextInput, recordingID: number, mode: DictationEditorMode) {
  const inputTag = findNodeHandle(input);
  if (inputTag !== null) void nativeKeyboard?.setDictationEditorMode?.(inputTag, recordingID, mode).catch(() => {});
}

export function ComposerKeyboardScope({ expanded = false, submitWithEnter, onKeyboardSubmit, ...viewProps }: KeyboardScopeProps) {
  return NativeKeyboardScope
    ? <NativeKeyboardScope {...viewProps} expanded={expanded} submitWithEnter={submitWithEnter} onKeyboardSubmit={onKeyboardSubmit} />
    : <View {...viewProps} />;
}
