import { resolveChatContentWidthPixels } from '@deeix/core';
import { Platform, type TextStyle } from 'react-native';
import { parseObject, type UserSettingsMap } from './api';

export function resolveChatDisplay(appearance: string | undefined, settings: UserSettingsMap) {
  const preferences = parseObject(appearance);
  // Body text is 15px on Web, with the three non-default scales from globals.css.
  const fontDelta = preferences.fontSize === 'small' ? -1.8 : preferences.fontSize === 'medium' ? 1.8 : preferences.fontSize === 'large' ? 3.6 : 0;
  const fontFamily = preferences.chatFont === 'mono' ? (Platform.OS === 'ios' ? 'Menlo' : 'monospace') :
    preferences.chatFont === 'songti' ? (Platform.OS === 'ios' ? 'Songti SC' : 'serif') :
    preferences.chatFont === 'heiti' ? (Platform.OS === 'ios' ? 'PingFang SC' : 'sans-serif') : undefined;
  const fontWeight: TextStyle['fontWeight'] = preferences.chatFontWeight === 'bold' ? '700' :
    preferences.chatFontWeight === 'semibold' ? '600' : preferences.chatFontWeight === 'medium' ? '500' : undefined;
  const maxWidth = resolveChatContentWidthPixels(settings['chat.content_width']);
  return {
    maxWidth, fontDelta, fontFamily, fontWeight,
    markdown: settings['chat.markdown_render'] !== 'false',
    showModel: settings['chat.show_model_info'] !== 'false',
    showCost: settings['chat.show_billing_cost'] !== 'false',
    showTokens: settings['chat.show_token_usage'] !== 'false',
    showLatency: settings['chat.show_latency'] !== 'false',
    showTrace: settings['chat.show_process_trace'] !== 'false',
    expandThinking: settings['chat.auto_expand_thinking'] !== 'false',
    expandTools: settings['chat.auto_expand_tool_calls'] !== 'false',
  };
}

export type ChatDisplay = ReturnType<typeof resolveChatDisplay>;
