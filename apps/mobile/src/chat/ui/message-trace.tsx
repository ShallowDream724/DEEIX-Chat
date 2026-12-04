import type { ConversationToolCallDetailResponse } from '@deeix/api-contract';
import { agentTraceDurationMS, formatReplyProcessDuration } from '@deeix/core/chat/reply-process';
import {
  toolSearchIconLimit, toolSearchIconSites, toolTraceCallID, toolTraceCategory, toolTraceSearchSites, toolTraceStatus,
  type ToolResultCategory, type ToolSearchSite,
} from '@deeix/core/chat/tool-result-presentation';
import { ChevronRight, Code2, FileText, Globe, Image as ImageIcon, Search, Sparkles, Terminal, Wrench } from 'lucide-react-native';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, Easing, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ChatDisplay } from '../../settings/display';
import type { ChatMessage } from '../runtime/types';
import type { ChatRuntime } from '../runtime/use-chat-runtime';
import { MessageMarkdown } from './message-markdown';
import { messageTraceCacheFor } from './message-trace-cache';
import { buildInlineTraceSteps, type InlineTraceStep, type TraceScope } from './message-trace-model';
import { ToolTraceContent, type TraceAssetAccess } from './message-tool-trace-content';
import type { ChatTheme } from './theme';
import { TimelinePinContext, TimelineTraceExpansionContext, messageKey } from './timeline-anchor';
import { useVisibleMessageResource } from './timeline-visibility';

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

function useDisclosureMotion(expanded: boolean) {
  const [phase, setPhase] = useState<'open' | 'opening' | 'closed' | 'closing'>(expanded ? 'open' : 'closed');
  const [height, setHeight] = useState(0);
  const [progress] = useState(() => new Animated.Value(expanded ? 1 : 0));
  if (expanded && (phase === 'closed' || phase === 'closing')) setPhase('opening');
  if (!expanded && (phase === 'open' || phase === 'opening')) setPhase('closing');
  const measured = height > 0;
  useLayoutEffect(() => {
    if (phase !== 'closing' && !(phase === 'opening' && measured)) return;
    const opening = phase === 'opening';
    const motion = Animated.timing(progress, { toValue: opening ? 1 : 0, duration: 350,
      easing: Easing.bezier(0.42, 0, 0.58, 1), useNativeDriver: false, isInteraction: false });
    motion.start(({ finished }) => {
      if (!finished) return;
      setPhase(opening ? 'open' : 'closed');
      if (!opening) setHeight(0);
    });
    return () => motion.stop();
  }, [phase, measured, progress]);
  const animatedHeight = useMemo(() => Animated.multiply(progress, height), [progress, height]);
  return { phase, height, setHeight, animatedHeight };
}

function TraceDisclosure({ anchorKey, title, status, duration, expanded, change, icon: Icon, children, adornment, colors }: {
  anchorKey: string; title: string; status?: string; duration?: string; expanded: boolean; change?: () => void;
  icon?: typeof Wrench; adornment?: ReactNode; children?: ReactNode; colors: ChatTheme;
}) {
  const hold = useContext(TimelinePinContext);
  const { phase, height, setHeight, animatedHeight } = useDisclosureMotion(expanded);
  const finish = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (phase === 'closed') {
      finish.current?.();
      finish.current = undefined;
    }
  }, [phase]);
  const natural = phase === 'open';
  return <View style={styles.step}>
    <Pressable accessibilityRole={change ? 'button' : undefined} accessibilityState={change ? { expanded } : undefined}
      onPress={change && (() => { finish.current = hold?.(anchorKey, expanded ? height : 0); change(); })}
      disabled={!change} hitSlop={{ top: 6, bottom: 6, right: 12 }} style={({ pressed }) => [styles.trigger, pressed && styles.pressed]}>
      {Icon && <Icon size={14} strokeWidth={1.75} color={status === '失败' ? colors.danger : colors.muted} />}
      <Text numberOfLines={1} style={[styles.title, { color: status === '失败' ? colors.danger : colors.muted }]}>{title}</Text>
      {adornment}
      {Boolean(status) && <Text numberOfLines={1} style={[styles.meta, { color: status === '失败' ? colors.danger : colors.muted }]}>{status}</Text>}
      {Boolean(duration) && <Text numberOfLines={1} style={[styles.meta, { color: colors.muted }]}>{duration}</Text>}
      {change && <ChevronRight size={13} color={colors.muted} style={{ transform: [{ rotate: expanded ? '90deg' : '0deg' }] }} />}
    </Pressable>
    {phase !== 'closed' && <Animated.View style={!natural && { overflow: 'hidden', height: animatedHeight }}
      pointerEvents={expanded ? 'auto' : 'none'} accessibilityElementsHidden={!expanded}
      importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}>
      <View style={[Icon && styles.content, !natural && styles.measureContent]} onLayout={event => setHeight(event.nativeEvent.layout.height)}>
        {children}
      </View>
    </Animated.View>}
  </View>;
}

export function ReplyProcessDisclosure({ message, colors, children }: { message: ChatMessage; colors: ChatTheme; children: ReactNode }) {
  const expandedMessages = useContext(TimelineTraceExpansionContext);
  const key = messageKey(message);
  const [expanded, setExpanded] = useState(() => expandedMessages?.has(key) ?? false);
  const change = () => {
    if (expanded) expandedMessages?.delete(key);
    else expandedMessages?.add(key);
    setExpanded(!expanded);
  };
  const trace = message.processTrace;
  const elapsed = useMemo(() => agentTraceDurationMS(trace?.events ?? [], trace?.upstreamThink, trace?.tools), [trace]);
  return <TraceDisclosure anchorKey={key} title={formatReplyProcessDuration(elapsed)} colors={colors} expanded={expanded} change={change}>
    {children}
  </TraceDisclosure>;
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
  return <TraceDisclosure anchorKey={messageKey(message)} title={title} status={statusText} duration={formatDuration(call.latency_ms)} colors={colors} icon={icons[category]}
    expanded={open} change={() => setOpenOverride(!open)} adornment={sites.length > 0 ? <SiteIcons sites={sites} width={width}
      onLoad={(url) => setReadyIcons((current) => current.includes(url) ? current : [...current, url])} /> : undefined}>
    <ToolDetail key={runID} step={step} category={category} runID={runID} colors={colors} load={load} onImage={onImage}
      readyIcons={readyIcons} onDiscoveredSites={setDiscoveredSites} assetAccess={assetAccess} />
  </TraceDisclosure>;
}

function TextRow({ step, message, display, colors, origin, request, pending, failed }: {
  step: Exclude<InlineTraceStep, { kind: 'tool' }>; message: ChatMessage; display: ChatDisplay; colors: ChatTheme; origin: string;
  request?: () => void; pending?: boolean; failed?: boolean;
}) {
  const [openOverride, setOpenOverride] = useState<boolean>();
  const thinking = step.kind === 'think';
  const active = thinking && message.streaming && toolTraceStatus(step.block.status) !== 'done';
  const open = openOverride ?? (active && display.expandThinking);
  return <TraceDisclosure anchorKey={messageKey(message)} title={thinking ? active ? '正在思考' : '已思考' : step.block.title || '处理过程'}
    icon={thinking ? Sparkles : FileText} colors={colors} expanded={open} change={() => {
      if (!open && request && !pending && !failed) request();
      setOpenOverride(!open);
    }}>
    <MessageMarkdown content={step.text} variant="thinking" streaming={message.streaming} plain={!display.markdown} colors={colors} origin={origin}
      fontDelta={display.fontDelta} fontFamily={display.fontFamily} fontWeight={display.fontWeight} />
    {request && (pending || failed) && <DetailStatus failed={Boolean(failed)} retry={request} colors={colors} />}
  </TraceDisclosure>;
}

export function MessageTrace({ message, display, colors, temporary, loaders, onImage, assetAccess, lastProcessSeq, scope = 'all' }: {
  message: ChatMessage; display: ChatDisplay; colors: ChatTheme; temporary: boolean; loaders: TraceLoaders;
  onImage: (url: string, name: string) => void; assetAccess: TraceAssetAccess; lastProcessSeq?: number; scope?: TraceScope;
}) {
  const { getMessageTrace, getToolCallDetail } = loaders;
  const traceCache = messageTraceCacheFor(getMessageTrace);
  const [width, setWidth] = useState(0);
  const [trace, setTrace] = useState(() => traceCache.read(message.publicID));
  const [attempt, setAttempt] = useState(0);
  const [requested, setRequested] = useState(false);
  const [failed, setFailed] = useState(false);
  const steps = useMemo(() => buildInlineTraceSteps(trace ?? message.processTrace, message.reasoningText, display.showTrace,
    message.streaming ? -Infinity : lastProcessSeq, scope), [trace, message.processTrace, message.reasoningText, display.showTrace, message.streaming, lastProcessSeq, scope]);
  const needsTrace = Boolean(!trace && message.processTrace?.detailOmitted && !temporary && !message.streaming && message.publicID);
  const visibleForPrefetch = useVisibleMessageResource(needsTrace && !requested && assetAccess.previewEnabled);
  if (visibleForPrefetch) setRequested(true);
  const loading = requested || attempt > 0;
  useEffect(() => {
    if (!loading || !needsTrace) return;
    // A reply may already be mounted outside the viewport when another row caches its trace.
    const cached = traceCache.read(message.publicID);
    if (cached) {
      setTrace(cached);
      return;
    }
    const controller = new AbortController();
    setFailed(false);
    void getMessageTrace(message.publicID, controller.signal).then((value) => {
      if (!controller.signal.aborted) {
        if (value.processTrace) {
          traceCache.remember(message.publicID, value.processTrace);
          setTrace(value.processTrace);
        } else setFailed(true);
      }
    }, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt, loading, needsTrace, getMessageTrace, message.publicID, traceCache]);
  if (!steps.length) return null;
  return <View style={styles.timeline} onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}>
    {steps.map((step) => step.kind === 'tool'
      ? <ToolRow key={step.key} step={step} message={message} display={display} colors={colors} temporary={temporary} width={width} load={getToolCallDetail} onImage={onImage} assetAccess={assetAccess} />
      : step.kind === 'assistant_text' ? <MessageMarkdown key={step.key} content={step.text} colors={colors} origin={assetAccess.session.origin}
        session={assetAccess.session} previewEnabled={assetAccess.previewEnabled} onImage={onImage} plain={!display.markdown}
        fontDelta={display.fontDelta} fontFamily={display.fontFamily} fontWeight={display.fontWeight} />
      : <TextRow key={step.key} step={step} message={message} display={display} colors={colors} origin={assetAccess.session.origin}
        request={needsTrace ? () => setAttempt((value) => value + 1) : undefined} pending={loading && !failed} failed={failed} />)}
  </View>;
}

const styles = StyleSheet.create({
  timeline: { alignSelf: 'stretch', gap: 2, marginBottom: 6 }, step: { alignSelf: 'stretch' },
  // The disclosure reads as inline text, so it hugs its label and fades on press instead of highlighting the row.
  trigger: { alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 31, paddingRight: 2 },
  pressed: { opacity: 0.55 },
  title: { flexShrink: 1, minWidth: 0, fontSize: 13, fontWeight: '500', lineHeight: 19 },
  meta: { fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'] },
  content: { paddingLeft: 21, paddingBottom: 8, gap: 6 },
  measureContent: { position: 'absolute', top: 0, left: 0, right: 0 },
  siteIcons: { flexDirection: 'row', alignItems: 'center', gap: 3 }, siteIcon: { width: 15, height: 15, borderRadius: 3 },
  pendingIcon: { position: 'absolute', opacity: 0 }, detailStatus: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 25 },
});
