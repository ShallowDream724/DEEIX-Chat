import { Platform } from "react-native";

export const platformModifierShortcut = Platform.OS === "ios" || Platform.OS === "macos" ? "meta_enter" : "ctrl_enter";
export type ChatSendShortcut = "enter" | typeof platformModifierShortcut;

export function resolveChatSendShortcut(value: string | undefined): ChatSendShortcut {
  return value === "ctrl_enter" || value === "meta_enter" ? platformModifierShortcut : "enter";
}
