import type { MessageProcessTraceResponse } from '@deeix/api-contract';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import type { ChatRuntime } from '../runtime/use-chat-runtime';
import type { ChatMessage } from '../runtime/types';
import { Panel, TextButton } from './controls';
import { MessageMarkdown } from './message-markdown';
import type { ChatTheme } from './theme';

export function MessageTrace({ message, runtime, colors, origin, onClose, onReadRich, onImage }: {
  message: ChatMessage; runtime: ChatRuntime; colors: ChatTheme; origin: string; onClose: () => void;
  onReadRich: (content: string) => void; onImage: (uri: string, name: string) => void;
}) {
  const [trace, setTrace] = useState<MessageProcessTraceResponse | null>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const summary = trace ?? message.processTrace;
  const fetchDetail = Boolean(message.processTrace?.detailOmitted && !runtime.temporary && message.publicID && !message.streaming);
  const { getMessageTrace } = runtime;
  useEffect(() => {
    if (!fetchDetail) return;
    const controller = new AbortController();
    setTrace(undefined);
    setError('');
    void getMessageTrace(message.publicID, controller.signal).then((value) => {
      if (!controller.signal.aborted) setTrace(value.processTrace);
    }, (reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '无法加载完整过程'); });
    return () => controller.abort();
  }, [attempt, fetchDetail, getMessageTrace, message.publicID]);
  const reasoning = message.reasoningText || summary?.upstreamThink?.contentMarkdown || summary?.process?.contentMarkdown;
  const eventSections = summary?.events?.filter((event) => event.contentMarkdown || event.title || event.summary) ?? [];
  return <Panel title="思考和工具" colors={colors} onClose={onClose}>
    <View style={styles.body}>
      {fetchDetail && trace === undefined && !error && <ActivityIndicator color={colors.muted} />}
      {error && <><Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text><TextButton label="重试" colors={colors} onPress={() => setAttempt((n) => n + 1)} /></>}
      {reasoning && <MessageMarkdown content={reasoning} colors={colors} origin={origin} onOpenRich={() => onReadRich(reasoning)} onImage={onImage} />}
      {eventSections.map((event) => <View key={event.eventID || event.seq} style={[styles.event, { borderTopColor: colors.border }]}>
        {(event.title || event.summary) && <Text style={{ color: colors.muted, fontSize: 13, fontWeight: '600' }}>{event.title || event.summary}</Text>}
        {event.contentMarkdown && event.contentMarkdown !== reasoning && <MessageMarkdown content={event.contentMarkdown} colors={colors} origin={origin} onOpenRich={() => onReadRich(event.contentMarkdown)} onImage={onImage} />}
      </View>)}
    </View>
  </Panel>;
}

const styles = StyleSheet.create({ body: { gap: 10, padding: 8 }, event: { gap: 4, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth } });
