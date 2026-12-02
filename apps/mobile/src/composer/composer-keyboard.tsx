import { requireNativeView, requireOptionalNativeModule } from "expo";
import { Platform, View, type NativeSyntheticEvent, type ViewProps } from "react-native";

type KeyboardScopeProps = ViewProps & {
  submitWithEnter: boolean;
  onKeyboardSubmit: (event: NativeSyntheticEvent<{ text: string }>) => void;
};

export const hasNativeComposerKeyboard = Platform.OS === "android" && Boolean(requireOptionalNativeModule("DeeixComposerKeyboard"));
const NativeKeyboardScope = hasNativeComposerKeyboard ? requireNativeView<KeyboardScopeProps>("DeeixComposerKeyboard") : null;

export function ComposerKeyboardScope({ submitWithEnter, onKeyboardSubmit, ...viewProps }: KeyboardScopeProps) {
  return NativeKeyboardScope
    ? <NativeKeyboardScope {...viewProps} submitWithEnter={submitWithEnter} onKeyboardSubmit={onKeyboardSubmit} />
    : <View {...viewProps} />;
}
