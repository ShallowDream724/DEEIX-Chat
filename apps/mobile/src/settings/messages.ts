import { useContext } from "react";
import english from "../../../web/i18n/messages/en-US/settings.json";
import chinese from "../../../web/i18n/messages/zh-CN/settings.json";
import { SettingsLocale } from "./controls";

export function settingsMessages(locale: string | undefined) {
  return locale === "en-US" ? english : chinese;
}

export function useSettingsMessages() {
  const english = useContext(SettingsLocale);
  return settingsMessages(english ? "en-US" : "zh-CN");
}
