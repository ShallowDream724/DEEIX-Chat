import type { ConversationToolCallDetailResponse, MessageProcessTraceResponse } from '@deeix/api-contract';
import {
  toolSearchIconLimit, toolSearchIconSites, toolTraceCallID, toolTraceCategory, toolTraceSearchSites, toolTraceStatus,
  type ToolResultCategory, type ToolSearchSite,
} from '@deeix/core/chat/tool-result-presentation';
import { ChevronRight, Code2, FileText, Globe, Image as ImageIcon, Search, Sparkles, Terminal, Wrench } from 'lucide-react-native';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ChatDisplay } from '../../settings/display';
import type { ChatMessage } from '../runtime/types';
import type { ChatRuntime } from '../runtime/use-chat-runtime';
import { buildInlineTraceSteps, type InlineTraceStep } from './message-trace-model';
import { ToolTraceContent, TraceText, type TraceAssetAccess } from './message-tool-trace-content';
import type { ChatTheme } from './theme';

type ToolStep = Extract<InlineTraceStep, { kind: 'tool' }>;
type TraceLoaders = Pick<ChatRuntime, 'getMessageTrace' | 'getToolCallDetail'>;
const icons = { web_search: Search, web_read: Globe, code_execution: Code2, shell: Terminal, image_generation: ImageIcon, generic: Wrench };
const toolTitles: Record<Exclude<ToolResultCategory, 'generic'>, { active: string; idle: string; done: string }> = {
  web_search: { active: '正在搜索', idle: '网页搜索', done: '已搜索' },
  web_read: { active: '正在读取网页', idle: '读取网页', done: '已读取网页' },
  code_execution: { active: '正在运行代码', idle: '运行代码', done: '已运行代码' },
  shell: { active: '正在运行命令', idle: '运行命令', done: '已运行命令' },
  image_generation: { active: '正在生成图片', idle: '生成图片', done: '已生成图片' },
};

function formatDuration(milliseconds: number | undefined) {
  if (!milliseconds || milliseconds < 0) return '';
  return milliseconds < 1000 ? `${milliseconds} 毫秒` : `${(milliseconds / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 秒`;
}

function SiteIcons({ sites, width, onLoad }: { sites: ToolSearchSite[]; width: number; onLoad: (url: string) => void }) {
  const [ready, setReady] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const limit = toolSearchIconLimit(width || 300);
  const candidates = sites.flatMap((site) => site.iconURL ? [{ key: `${site.hostname}:${site.iconURL}`, url: site.iconURL }] : [])
    .filter(({ key }) => !failed.includes(key)).slice(0, limit);
  if (!candidates.length) return null;
  const appended = ready.flatMap((key) => candidates.find((candidate) => candidate.key === key) ?? []);
  const pending = candidates.filter(({ key }) => !ready.includes(key));
  return <View accessible={false} importantForAccessibility="no-hide-descendants" pointerEvents="none" style={styles.siteIcons}>
    {[...appended, ...pending].map(({ key, url }) => <Image key={key} source={{ uri: url, cache: 'force-cache' }} accessibilityIgnoresInvertColors fadeDuration={0}
      style={[styles.siteIcon, !ready.includes(key) && styles.pendingIcon]}
      onLoad={() => { setReady((current) => current.includes(key) ? current : [...current, key]); onLoad(url); }}
      onError={() => setFailed((current) => current.includes(key) ? current : [...current, key])} />)}
  </View>;
}

function TraceDisclosure({ title, status, duration, expanded, change, icon: Icon, children, adornment, colors }: {
  title: string; status?: string; duration?: string; expanded: boolean; change?: () => void;
  icon: typeof Wrench; adornment?: ReactNode; children?: ReactNode; colors: ChatTheme;
}) {
  return <View style={styles.step}>
    <Pressable accessibilityRole={change ? 'button' : undefined} accessibilityState={change ? { expanded } : undefined} onPress={change}
      disabled={!change} style={({ pressed }) => [styles.trigger, pressed && { backgroundColor: colors.bubble }]}>
      <Icon size={14} strokeWidth={1.75} color={status === '失败' ? colors.danger : colors.muted} />
      <Text numberOfLines={1} style={[styles.title, { color: status === '失败' ? colors.danger : colors.muted }]}>{title}</Text>
      {adornment}
      {Boolean(status) && <Text numberOfLines={1} style={[styles.meta, { color: status === '失败' ? colors.danger : colors.muted }]}>{status}</Text>}
      {Boolean(duration) && <Text numberOfLines={1} style={[styles.meta, { color: colors.muted }]}>{duration}</Text>}
      {change && <ChevronRight size={13} color={colors.muted} style={{ transform: [{ rotate: expanded ? '90deg' : '0deg' }] }} />}
    </Pressable>
    {expanded && <View style={styles.content}>{children}</View>}
  </View>;
}

function DetailStatus({ failed, retry, colors }: { failed: boolean; retry: () => void; colors: ChatTheme }) {
  return failed ? <View style={styles.detailStatus}>
    <Text accessibilityRole="alert" style={[styles.meta, { color: colors.danger }]}>详情加载失败</Text>
    <Pressable accessibilityRole="button" hitSlop={7} onPress={retry}><Text style={[styles.meta, { color: colors.accent }]}>重试</Text></Pressable>
  </View> : <View accessibilityRole="progressbar" accessibilityLabel="正在加载详情" style={styles.detailStatus}>
    <ActivityIndicator size="small" color={colors.muted} />
    <Text style={[styles.meta, { color: colors.muted }]}>正在加载详情</Text>
  </View>;
}

function ToolDetail({ step, category, runID, colors, load, onImage, readyIcons, onDiscoveredSites, assetAccess }: {
  step: ToolStep; category: ToolResultCategory; runID: string; colors: ChatTheme;
  load: TraceLoaders['getToolCallDetail']; onImage: (url: string, name: string) => void;
  readyIcons: string[]; assetAccess: TraceAssetAccess;
  onDiscoveredSites: (sites: ToolSearchSite[]) => void;
}) {
  const [detail, setDetail] = useState<ConversationToolCallDetailResponse>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const callID = toolTraceCallID(step.call);
  const canLoad = Boolean(runID && callID);
  useEffect(() => {
    if (!canLoad) return;
    const controller = new AbortController();
    setFailed(false);
    void load(runID, callID, controller.signal).then((value) => {
      if (!controller.signal.aborted) setDetail(value);
    }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt, canLoad, callID, load, runID]);
  useEffect(() => {
    if (category === 'web_search' && detail?.outputJSON) {
      onDiscoveredSites(toolSearchIconSites(toolTraceSearchSites(step.call, detail.outputJSON)));
    }
  }, [category, detail, onDiscoveredSites, step.call]);
  return <>
    <ToolTraceContent call={step.call} detail={detail} category={category} fallback={step.text} colors={colors} onImage={onImage} readyIcons={readyIcons} assetAccess={assetAccess} />
    {canLoad && !detail && <DetailStatus failed={failed} retry={() => setAttempt((value) => value + 1)} colors={colors} />}
  </>;
}

function ToolRow({ step, message, display, colors, width, temporary, load, onImage, assetAccess }: {
  step: ToolStep; message: ChatMessage; display: ChatDisplay; colors: ChatTheme; width: number;
  temporary: boolean; load: TraceLoaders['getToolCallDetail']; onImage: (url: string, name: string) => void; assetAccess: TraceAssetAccess;
}) {
  const [openOverride, setOpenOverride] = useState<boolean>();
  const [readyIcons, setReadyIcons] = useState<string[]>([]);
  const [discoveredSites, setDiscoveredSites] = useState<ToolSearchSite[]>([]);
  const { call } = step;
  const category = toolTraceCategory(call);
  const status = toolTraceStatus(call.status || step.block.status);
  const active = message.streaming && status === 'active';
  const open = openOverride ?? (active && display.expandTools);
  const generic = call.display_name?.trim() || call.name?.trim() || call.type?.trim() || '工具调用';
  const labels = category === 'generic' ? undefined : toolTitles[category];
  const title = labels ? active ? labels.active : status === 'done' ? labels.done : labels.idle : generic;
  const statusText = status === 'failed' ? '失败' : status === 'incomplete' ? '结果不完整' : category === 'generic' && active ? '进行中' : '';
  const sites = useMemo(() => category === 'web_search' ? toolSearchIconSites(toolTraceSearchSites(call), discoveredSites) : [], [call, category, discoveredSites]);
  const runID = temporary || message.streaming ? '' : call.detail_run_id?.trim() || message.runID || '';
  return <TraceDisclosure title={title} status={statusText} duration={formatDuration(call.latency_ms)} colors={colors} icon={icons[category]}
    expanded={open} change={() => setOpenOverride(!open)} adornment={sites.length > 0 ? <SiteIcons sites={sites} width={width}
      onLoad={(url) => setReadyIcons((current) => current.includes(url) ? current : [...current, url])} /> : undefined}>
    <ToolDetail key={runID} step={step} category={category} runID={runID} colors={colors} load={load} onImage={onImage}
      readyIcons={readyIcons} onDiscoveredSites={setDiscoveredSites} assetAccess={assetAccess} />
  </TraceDisclosure>;
}

function TextRow({ step, message, display, colors, request, pending, failed }: {
  step: Exclude<InlineTraceStep, { kind: 'tool' }>; message: ChatMessage; display: ChatDisplay; colors: ChatTheme;
  request?: () => void; pending?: boolean; failed?: boolean;
}) {
  const [openOverride, setOpenOverride] = useState<boolean>();
  const thinking = step.kind === 'think';
  const active = thinking && message.streaming && toolTraceStatus(step.block.status) !== 'done';
  const open = openOverride ?? (active && display.expandThinking);
  return <TraceDisclosure title={thinking ? active ? '正在思考' : '已思考' : step.block.title || '处理过程'}
    icon={thinking ? Sparkles : FileText} colors={colors} expanded={open} change={() => {
      if (!open && request && !pending && !failed) request();
      setOpenOverride(!open);
    }}>
    <TraceText value={step.text} colors={colors} />
    {request && (pending || failed) && <DetailStatus failed={Boolean(failed)} retry={request} colors={colors} />}
  </TraceDisclosure>;
}

export function MessageTrace({ message, display, colors, temporary, loaders, onImage, assetAccess }: {
  message: ChatMessage; display: ChatDisplay; colors: ChatTheme; temporary: boolean; loaders: TraceLoaders;
  onImage: (url: string, name: string) => void; assetAccess: TraceAssetAccess;
}) {
  const [width, setWidth] = useState(0);
  const [trace, setTrace] = useState<MessageProcessTraceResponse>();
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const steps = useMemo(() => buildInlineTraceSteps(trace ?? message.processTrace, message.reasoningText, display.showTrace),
    [trace, message.processTrace, message.reasoningText, display.showTrace]);
  const needsTrace = Boolean(!trace && message.processTrace?.detailOmitted && !temporary && !message.streaming && message.publicID);
  const { getMessageTrace, getToolCallDetail } = loaders;
  useEffect(() => {
    if (!attempt || !needsTrace) return;
    const controller = new AbortController();
    setFailed(false);
    void getMessageTrace(message.publicID, controller.signal).then((value) => {
      if (!controller.signal.aborted) {
        if (value.processTrace) setTrace(value.processTrace);
        else setFailed(true);
      }
    }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt, needsTrace, getMessageTrace, message.publicID]);
  if (!steps.length) return null;
  return <View style={styles.timeline} onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}>
    {steps.map((step) => step.kind === 'tool'
      ? <ToolRow key={step.key} step={step} message={message} display={display} colors={colors} temporary={temporary} width={width} load={getToolCallDetail} onImage={onImage} assetAccess={assetAccess} />
      : <TextRow key={step.key} step={step} message={message} display={display} colors={colors}
        request={needsTrace ? () => setAttempt((value) => value + 1) : undefined} pending={attempt > 0 && !failed} failed={failed} />)}
  </View>;
}

const styles = StyleSheet.create({
  timeline: { alignSelf: 'stretch', gap: 2 }, step: { alignSelf: 'stretch' },
  trigger: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 31, borderRadius: 6, paddingRight: 2 },
  title: { flexShrink: 1, minWidth: 0, fontSize: 13, fontWeight: '500', lineHeight: 19 },
  meta: { fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'] },
  content: { paddingLeft: 21, paddingBottom: 5, gap: 6 },
  siteIcons: { flexDirection: 'row', alignItems: 'center', gap: 3 }, siteIcon: { width: 15, height: 15, borderRadius: 3 },
  pendingIcon: { position: 'absolute', opacity: 0 }, detailStatus: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 25 },
});
