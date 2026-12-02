import * as Clipboard from 'expo-clipboard';
import { Check, Copy } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { UpstreamDebug } from '../runtime/upstream-debug';
import { IconButton, Panel, TextButton } from './controls';
import type { ChatTheme } from './theme';

function jsonBody(body: string, readable: boolean) {
  try {
    const pretty = JSON.stringify(JSON.parse(body), null, 2);
    return readable ? pretty.replace(/(?:[^\\]|^)\\(?:r\\n|n)/g, (line) => line[0] === '\\' ? '\n' : `${line[0]}\n`) : pretty;
  } catch {
    return body;
  }
}

function debugText(body: string, raw: boolean) {
  if (raw) return body;
  const streamed = body.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim())
    .filter((line) => line && line !== '[DONE]');
  return streamed.length ? streamed.map((line, index) => `事件 ${index + 1}\n${jsonBody(line, true)}`).join('\n\n') : jsonBody(body, true);
}

export function UpstreamDebugPanel({ details, requestID, colors, onClose }: {
  details: UpstreamDebug; requestID?: string; colors: ChatTheme; onClose: () => void;
}) {
  const [side, setSide] = useState<'request' | 'response'>(details.request ? 'request' : 'response');
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const body = details[side]?.body || '';
  const label = side === 'request'
    ? [details.request?.method, details.request?.path].filter(Boolean).join(' ')
    : details.response?.status ? `HTTP ${details.response.status}` : '';
  const shown = useMemo(() => debugText(body, raw), [body, raw]);
  const toggleSide = (next: typeof side) => { setSide(next); setCopied(false); setCopyFailed(false); };
  const copy = () => void Clipboard.setStringAsync(raw ? body : jsonBody(body, false)).then((success) => {
    setCopied(success);
    setCopyFailed(!success);
  }, () => setCopyFailed(true));
  return <Panel title="上游请求详情" colors={colors} onClose={onClose}>
    {!!requestID && <Text selectable style={[styles.metadata, { color: colors.muted }]}>错误 ID · {requestID}</Text>}
    <View style={styles.controls}>
      {details.request && <TextButton label="请求" primary={side === 'request'} colors={colors} onPress={() => toggleSide('request')} />}
      {details.response && <TextButton label="响应" primary={side === 'response'} colors={colors} onPress={() => toggleSide('response')} />}
    </View>
    {!!label && <Text selectable style={[styles.metadata, { color: colors.muted }]}>{label}</Text>}
    {!!body && <View style={styles.controls}>
      <TextButton label="格式化" primary={!raw} colors={colors} onPress={() => setRaw(false)} />
      <TextButton label="原始" primary={raw} colors={colors} onPress={() => setRaw(true)} />
      <IconButton icon={copied ? Check : Copy} label={copied ? '已复制' : '复制内容'} colors={colors} onPress={copy} />
    </View>}
    {copyFailed && <Text accessibilityRole="alert" style={[styles.metadata, { color: colors.danger }]}>复制失败</Text>}
    <Text selectable style={[styles.body, { color: body ? colors.foreground : colors.muted, backgroundColor: colors.background }]}>{shown || '暂无内容'}</Text>
  </Panel>;
}

const styles = StyleSheet.create({
  controls: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5, margin: 5 },
  metadata: { margin: 7, fontSize: 13 },
  body: { borderRadius: 8, margin: 7, padding: 9, fontFamily: 'monospace', fontSize: 12, lineHeight: 18 },
});
