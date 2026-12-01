import type { RunResponse } from '@deeix/api-contract';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { mobileCost, mobileReceipt } from '../../billing/receipt';
import { normalizeBillingDisplayCurrency, type BillingDisplayOptions } from '@deeix/core/billing/billing-display';
import type { MobileSession } from '../../session/types';
import type { ChatMessage } from '../runtime/types';
import { requestData } from './chat-web-api';
import { Panel, type PanelAnchor } from './controls';
import { generationDuration } from './message-row';
import { ModelMark } from './model-mark';
import type { ChatTheme } from './theme';

const effortNames: Record<string, string> = { none: '关闭', minimal: '最小', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大', ultra: '超高' };
const number = new Intl.NumberFormat('zh-CN');

export function ReplyDetails({ message, session, conversationID, colors, onClose, anchor }: {
  message: ChatMessage; session: MobileSession; conversationID?: string; colors: ChatTheme; onClose: () => void; anchor?: PanelAnchor;
}) {
  const [expanded, setExpanded] = useState(false);
  const [metrics, setMetrics] = useState<RunResponse>();
  const [display, setDisplay] = useState<BillingDisplayOptions>();
  const request = session.request;
  const runID = message.runID;
  useEffect(() => {
    if (!conversationID || !runID) return;
    const controller = new AbortController();
    void requestData<{ results: RunResponse[] }>(request, `/api/v1/conversations/${encodeURIComponent(conversationID)}/runs?page=1&page_size=100`, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setMetrics(data.results?.find((run) => run.runID === runID)); }, () => undefined);
    return () => controller.abort();
  }, [conversationID, request, runID]);

  const cost = message.billingCost;
  const billing = cost && cost.billingMode !== 'self' ? cost : undefined;
  useEffect(() => {
    if (!billing) return;
    const controller = new AbortController();
    void requestData<{ config?: { displayCurrency?: string; usdToCNYRate?: number | null } }>(request, '/api/v1/billing/config', { signal: controller.signal })
      .then(({ config }) => {
        if (controller.signal.aborted) return;
        setDisplay({ currency: normalizeBillingDisplayCurrency(config?.displayCurrency), usdToCnyRate: config?.usdToCNYRate });
      }, () => undefined);
    return () => controller.abort();
  }, [billing, request]);
  const receipt = useMemo(() => billing ? mobileReceipt(message, display) : [], [billing, message, display]);
  const created = Date.parse(message.createdAt);
  const updated = Date.parse(message.updatedAt);
  const first = generationDuration(metrics?.firstTokenLatencyMS || message.firstLatencyMS || 0);
  const elapsed = generationDuration(metrics?.totalLatencyMS || message.latencyMS || (!message.editedAt ? updated - created : 0));
  const rows: [string, number][] = [
    ['输入', message.inputTokens], ['缓存读取', message.cacheReadTokens], ['缓存写入', message.cacheWriteTokens],
    ['推理', message.reasoningTokens], ['输出', message.outputTokens],
  ];

  return <Panel title="回复详情" colors={colors} onClose={onClose} anchor={anchor}>
    <View style={styles.model}>
      <ModelMark origin={session.origin} color={colors.muted} icon={message.modelIcon} size={23} />
      <Text selectable numberOfLines={3} style={{ flex: 1, color: colors.foreground, fontSize: 16, fontWeight: '600' }}>{message.platformModelName || '模型'}</Text>
    </View>
    {message.reasoningEffort && <DetailValue colors={colors} name="推理强度" value={effortNames[message.reasoningEffort] ?? message.reasoningEffort} />}
    {billing && <>
      <View style={styles.line}>
        <Text style={[styles.label, { color: colors.muted }]}>本次费用</Text>
        <Pressable disabled={!receipt.length} accessibilityRole="button" accessibilityLabel={`${expanded ? '收起' : '展开'}本次费用明细，${mobileCost(billing.billedNanousd, display)}`}
          accessibilityState={{ expanded, disabled: !receipt.length }} onPress={() => setExpanded((value) => !value)}
          style={({ pressed }) => [styles.cost, { backgroundColor: pressed ? colors.bubble : 'transparent' }]}>
          <Text style={[styles.value, { color: colors.foreground }]}>{mobileCost(billing.billedNanousd, display)}</Text>
        </Pressable>
      </View>
      {expanded && <View style={[styles.receipt, { backgroundColor: colors.background, borderColor: colors.border }]}>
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
      </View>}
    </>}
    {rows.map(([name, count]) => <DetailValue colors={colors} key={name} name={name} value={number.format(Math.max(0, count || 0))} />)}
    {first && <DetailValue colors={colors} name="首次延迟" value={first} />}
    {elapsed && <DetailValue colors={colors} name="总耗时" value={elapsed} />}
    {Number.isFinite(created) && <DetailValue colors={colors} name="消息时间" value={new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(created)} />}
  </Panel>;
}

function DetailValue({ name, value, colors, small }: { name: string; value: string; colors: ChatTheme; small?: boolean }) {
  return <View style={[styles.line, small && styles.smallLine]}>
    <Text style={[styles.label, { color: colors.muted }]}>{name}</Text><Text selectable style={[styles.value, { color: colors.foreground }]}>{value}</Text>
  </View>;
}

const styles = StyleSheet.create({
  model: { padding: 9, flexDirection: 'row', alignItems: 'center', gap: 9 },
  line: { minHeight: 32, paddingHorizontal: 9, gap: 7, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, smallLine: { minHeight: 27, paddingHorizontal: 4 },
  label: { fontSize: 13, flexShrink: 1 }, value: { fontSize: 13, fontVariant: ['tabular-nums'], textAlign: 'right', flexShrink: 1 },
  cost: { minHeight: 38, paddingLeft: 10, flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 7 },
  receipt: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 6, gap: 4 },
  table: { gap: 4 }, tableRow: { flexDirection: 'row', minHeight: 28, borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { fontSize: 11, fontVariant: ['tabular-nums'], paddingHorizontal: 3, paddingVertical: 4, flexShrink: 0 }, note: { fontSize: 12, padding: 4 },
});
