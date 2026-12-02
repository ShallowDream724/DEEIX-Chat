import type { RunResponse } from '@deeix/api-contract';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import { mobileCost, mobileReceipt } from '../../billing/receipt';
import { useBillingDisplay } from '../../billing/use-billing-display';
import type { MobileSession } from '../../session/types';
import type { ChatMessage } from '../runtime/types';
import { requestData } from './chat-web-api';
import { ModelPopover } from '../../composer/model-popover';
import type { ChatDisplay } from '../../settings/display';
import { generationDuration } from './message-row';
import { ModelMark } from '../../composer/model-controls';
import type { ChatTheme } from './theme';

const effortNames: Record<string, string> = { none: '关闭', minimal: '最小', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', ultra: '超高' };
const number = new Intl.NumberFormat('zh-CN');

type Timing = Pick<RunResponse, 'firstTokenLatencyMS' | 'totalLatencyMS'>;
type DetailsCache = { id: string; timings: Map<string, Timing> };
const accounts = new WeakMap<MobileSession, DetailsCache>();
function accountCache(session: MobileSession) {
  const previous = accounts.get(session);
  if (previous?.id === session.sessionID) return previous;
  const cache: DetailsCache = { id: session.sessionID, timings: new Map() };
  accounts.set(session, cache);
  return cache;
}

export function ReplyDetails({ message, session, conversationID, colors, onClose, anchor, display: preferences, catalogIcon }: {
  message: ChatMessage; session: MobileSession; conversationID?: string; colors: ChatTheme; onClose: () => void;
  anchor: React.RefObject<View | null>; display: ChatDisplay; catalogIcon?: string;
}) {
  const { width, fontScale } = useWindowDimensions();
  const cache = accountCache(session);
  const [expanded, setExpanded] = useState(false);
  const [metrics, setMetrics] = useState<Timing | undefined>(() => cache.timings.get(message.runID));
  const request = session.request;
  const runID = message.runID;
  useEffect(() => {
    if (!preferences.showLatency || message.firstTokenLatencyMS != null || message.firstLatencyMS || cache.timings.has(runID) || !conversationID || !runID) return;
    const controller = new AbortController();
    void requestData<{ results: RunResponse[] }>(request, `/api/v1/conversations/${encodeURIComponent(conversationID)}/runs?page=1&page_size=100`, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        for (const run of data.results ?? []) {
          if (!run.runID || !(run.firstTokenLatencyMS || run.totalLatencyMS)) continue;
          cache.timings.set(run.runID, { firstTokenLatencyMS: run.firstTokenLatencyMS, totalLatencyMS: run.totalLatencyMS });
        }
        while (cache.timings.size > 200) cache.timings.delete(cache.timings.keys().next().value!);
        setMetrics(cache.timings.get(runID));
      }, () => undefined);
    return () => controller.abort();
  }, [cache, conversationID, message.firstLatencyMS, message.firstTokenLatencyMS, preferences.showLatency, request, runID]);

  const cost = message.billingCost;
  const billing = preferences.showCost && cost && cost.billingMode !== 'self' ? cost : undefined;
  const display = useBillingDisplay(session, Boolean(billing));
  const receipt = useMemo(() => billing ? mobileReceipt(message, display) : [], [billing, message, display]);
  const first = generationDuration(message.firstTokenLatencyMS || message.firstLatencyMS || metrics?.firstTokenLatencyMS || 0);
  const elapsed = generationDuration(metrics?.totalLatencyMS || message.latencyMS);
  const rows: [string, number][] = [
    ['输入', message.inputTokens], ['缓存读取', message.cacheReadTokens], ['缓存写入', message.cacheWriteTokens],
    ['推理', message.reasoningTokens], ['输出', message.outputTokens],
  ];

  const compactWidth = (width >= 760 ? 202 : 174) * Math.max(1, fontScale);
  return <ModelPopover anchor={anchor} close={onClose} closeLabel="关闭回复详情" preferredHeight={174 * fontScale}
    width={expanded ? Math.min(width - 20, 322 * Math.max(1, fontScale)) : compactWidth}
    style={{ position: 'absolute', borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
      backgroundColor: colors.surface, elevation: 4, boxShadow: '0 3px 12px #211b1320' }}>
    <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} bounces={false} contentContainerStyle={styles.body}>
    {!expanded && <>
    {preferences.showModel && <View style={styles.model}>
      <ModelMark origin={session.origin} color={colors.muted} icon={message.modelIcon || catalogIcon || message.modelVendor} size={16} />
      <Text selectable numberOfLines={3} style={{ flexShrink: 1, color: colors.foreground, fontSize: 12, lineHeight: 16, fontWeight: '600' }}>{message.platformModelName || '模型'}</Text>
    </View>}
    {preferences.showModel && message.reasoningEffort && <DetailValue colors={colors} name="推理强度" value={effortNames[message.reasoningEffort] ?? message.reasoningEffort} />}
    {billing &&
      <View style={styles.line}>
        <Text style={[styles.label, { color: colors.muted }]}>本次费用</Text>
        <Pressable disabled={!receipt.length} accessibilityRole="button" accessibilityLabel={`${expanded ? '收起' : '展开'}本次费用明细，${mobileCost(billing.billedNanousd, display)}`}
          accessibilityState={{ expanded, disabled: !receipt.length }} onPress={() => setExpanded((value) => !value)}
          style={({ pressed }) => [styles.cost, { backgroundColor: pressed ? colors.bubble : 'transparent' }]}>
          <Text style={[styles.value, { color: colors.foreground }]}>{mobileCost(billing.billedNanousd, display)}</Text>
        </Pressable>
      </View>}
    {preferences.showTokens && rows.map(([name, count]) => <DetailValue colors={colors} key={name} name={name} value={number.format(Math.max(0, count || 0))} />)}
    {preferences.showLatency && first && <DetailValue colors={colors} name="首次延迟" value={first} />}
    {preferences.showLatency && elapsed && <DetailValue colors={colors} name="生成用时" value={elapsed} />}
    </>}
    {expanded && <>
      <Pressable accessibilityRole="button" accessibilityLabel="返回回复详情" onPress={() => setExpanded(false)} style={styles.receiptHeader}>
        <ChevronLeft size={15} color={colors.muted} /><Text style={{ fontSize: 13, color: colors.foreground, fontWeight: '600' }}>费用明细</Text>
      </Pressable>
      <View style={styles.receipt}>
        {receipt.map((line, index) => {
          if (line.type === 'divider') return <View key={index} style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />;
          if (line.type === 'row') return <DetailValue key={index} colors={colors} name={line.left} value={line.right} small />;
          return <View key={index} style={styles.table}>
            {line.rangeLabel && <Text style={[styles.note, { color: colors.muted }]}>{line.rangeLabel}</Text>}
            <ScrollView horizontal nestedScrollEnabled><View>
              {[{ item: '计费项', tokens: '用量', unitPrice: '单价', amount: '金额' }, ...line.rows].map((row, rowIndex) => (
                <View key={rowIndex} style={[styles.tableRow, { borderColor: colors.border }]}>
                  {([row.item, row.tokens, row.unitPrice, row.amount] as const).map((value, column) => <Text key={column} selectable style={[styles.cell, { color: rowIndex < 1 ? colors.muted : colors.foreground, width: column === 0 ? 87 : column === 2 ? 88 : 66 }]}>{value}</Text>)}
                </View>
              ))}
            </View></ScrollView>
            {line.subtotalAmount && <DetailValue colors={colors} name="小计" value={line.subtotalAmount} small />}
          </View>;
        })}
      </View>
    </>}
    </ScrollView>
  </ModelPopover>;
}

function DetailValue({ name, value, colors, small }: { name: string; value: string; colors: ChatTheme; small?: boolean }) {
  return <View style={[styles.line, small && styles.smallLine]}>
    <Text style={[styles.label, { color: colors.muted }]}>{name}</Text><Text selectable style={[styles.value, { color: colors.foreground }]}>{value}</Text>
  </View>;
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 10, paddingVertical: 8 },
  model: { paddingBottom: 5, flexDirection: 'row', alignItems: 'center', gap: 6 },
  line: { minHeight: 17, columnGap: 5, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, smallLine: { minHeight: 22 },
  label: { fontSize: 11, lineHeight: 16, flexShrink: 1 }, value: { fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'], textAlign: 'right', flexShrink: 1 },
  cost: { minHeight: 22, paddingLeft: 8, flexDirection: 'row', alignItems: 'center', borderRadius: 5 },
  receipt: { gap: 4 }, receiptHeader: { minHeight: 34, flexDirection: 'row', alignItems: 'center', gap: 5 },
  table: { gap: 4 }, tableRow: { flexDirection: 'row', minHeight: 28, borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { fontSize: 11, fontVariant: ['tabular-nums'], paddingHorizontal: 3, paddingVertical: 4, flexShrink: 0 }, note: { fontSize: 12, padding: 4 },
});
