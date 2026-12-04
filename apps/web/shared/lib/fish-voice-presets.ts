// Fish Official voice-library IDs, passed to /v1/tts as reference_id.
// One clear, general-purpose voice per language so a reply can be read to a
// speaker of that language; administrators set their preferred default by ID.
export const FISH_VOICE_PRESETS = [
  { id: "74c6aba5cbf94a15bbdc547ffce5cb38", key: "yutong", name: "语彤 Yutong", locale: "zh" },
  { id: "91ec588cf8ef443a9c0d5b21d0c1fa36", key: "shihan", name: "詩涵 Shihan", locale: "zh-TW" },
  { id: "50c586f7c811466cac751c28c3e4a671", key: "wingsze", name: "詠詩 Wing Sze", locale: "yue" },
  { id: "933563129e564b19a115bedd57b7406a", key: "sarah", name: "Sarah", locale: "en" },
  { id: "d738c70d206149e69f8e3b6fc8af9d96", key: "jin", name: "じん Jin", locale: "ja" },
  { id: "96ed4e3f47334430b990df471d0a0268", key: "hayoon", name: "하윤 Hayoon", locale: "ko" },
  { id: "b871e425b6c0442baa5cf73f6c336bbe", key: "artyom", name: "Артём Artyom", locale: "ru" },
  { id: "3f065d660212478a9c697fa965b4d098", key: "carmen", name: "Carmen", locale: "es" },
  { id: "10a3a20742114a4ea6dd441e7591850f", key: "manon", name: "Manon", locale: "fr" },
  { id: "7b7c88bf825a4ab3bca27d55c26ddf16", key: "leon", name: "Leon", locale: "de" },
  { id: "0e26d2df0d0848e3b34099bfb55fd6ea", key: "beatriz", name: "Beatriz", locale: "pt" },
  { id: "0b14f34a13a94ed88fe6113193749bb0", key: "fatima", name: "فاطمة Fatima", locale: "ar" },
] as const;

export type FishVoiceLocale = (typeof FISH_VOICE_PRESETS)[number]["locale"];

// Language names a user may type to find a preset, beyond its localized label.
export const FISH_VOICE_LANGUAGE_ALIASES: Readonly<Record<FishVoiceLocale, readonly string[]>> = {
  zh: ["Chinese", "Mandarin", "中文", "普通话", "普通話", "汉语", "漢語", "中国語"],
  "zh-TW": ["Taiwanese", "Taiwan", "Chinese", "中文", "台湾", "台灣", "臺灣", "國語", "繁体", "繁體"],
  yue: ["Cantonese", "Hong Kong", "粤语", "粵語", "广东话", "廣東話", "香港"],
  en: ["English", "英语", "英語", "英文"],
  ja: ["Japanese", "日语", "日語", "日文", "日本語"],
  ko: ["Korean", "韩语", "韓語", "韩文", "한국어"],
  ru: ["Russian", "俄语", "俄語", "Русский"],
  es: ["Spanish", "西班牙语", "西班牙語", "西语", "Español"],
  fr: ["French", "法语", "法語", "Français"],
  de: ["German", "德语", "德語", "Deutsch"],
  pt: ["Portuguese", "Brazilian", "葡萄牙语", "葡萄牙語", "葡语", "巴西", "Português"],
  ar: ["Arabic", "阿拉伯语", "阿拉伯語", "العربية"],
};
