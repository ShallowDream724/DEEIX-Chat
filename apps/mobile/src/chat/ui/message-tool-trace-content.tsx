import type { ConversationToolCallDetailResponse } from '@deeix/api-contract';
import {
  collectToolImageSources, collectToolNarrativeText, collectToolSearchQueries, collectToolStrings,
  defaultToolSoftWrap, isToolPayloadRecord, normalizeHTTPLink, parseToolPayload,
  readToolPayloadString, toolPresentationInput, toolTraceCallID, toolTraceInput, toolTraceOutput,
  toolSearchSiteLabel, toolSearchSiteRowLimit, toolTraceSearchSites, type ToolResultCategory, type ToolSearchSite, type ToolTraceCall,
} from '@deeix/core/chat/tool-result-presentation';
import * as Clipboard from 'expo-clipboard';
import { ArrowUpRight, ChevronDown, Copy } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { MobileSession } from '../../session/types';
import { resolveHttpURL } from './chat-web-api';
import { inlinePictureURI } from './message-attachment-source';
import { MessageImageThumbnail } from './message-image-thumbnail';
import type { ChatTheme } from './theme';

const PREVIEW_LINES = 10;
const PREVIEW_CHARACTERS = 2400;
const SITE_GAP = 6;
const SITE_MIN_HEIGHT = 29;
export type TraceAssetAccess = { session: MobileSession; previewEnabled: boolean };

function InlineAction({ label, colors, onPress, expanded }: { label: string; colors: ChatTheme; onPress: () => void; expanded?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={expanded === undefined ? undefined : { expanded }} onPress={onPress} hitSlop={5} style={styles.action}>
    <Text style={[styles.actionText, { color: colors.accent }]}>{label}</Text>
  </Pressable>;
}

export function TraceText({ value, colors, label, kind, error }: { value: string; colors: ChatTheme; label?: string; kind?: string; error?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [wrapOverride, setWrapOverride] = useState<boolean>();
  const [copied, setCopied] = useState('');
  if (!value.trim()) return null;
  const lines = value.split('\n', PREVIEW_LINES + 1);
  const long = value.length > PREVIEW_CHARACTERS || lines.length > PREVIEW_LINES;
  const text = !expanded && long ? `${lines.slice(0, PREVIEW_LINES).join('\n').slice(0, PREVIEW_CHARACTERS)}…` : value;
  const wrap = wrapOverride ?? defaultToolSoftWrap(value, kind);
  const color = error ? colors.danger : colors.foreground;
  const body = <Text selectable style={[styles.text, kind && styles.monospace, { color }]}>{text}</Text>;
  return <View style={[styles.textBlock, { borderColor: colors.border }]}>
    <View style={styles.textActions}>
      {label ? <Text style={[styles.label, { color: colors.muted }]}>{label}</Text> : <View style={styles.flex} />}
      {(kind || long) && <InlineAction label={wrap ? '取消换行' : '自动换行'} colors={colors} onPress={() => setWrapOverride(!wrap)} />}
      <Pressable accessibilityRole="button" accessibilityLabel={copied || '复制原文'} hitSlop={5} style={styles.action} onPress={() => {
        void Clipboard.setStringAsync(value).then((ok) => setCopied(ok ? '已复制' : '复制失败'), () => setCopied('复制失败'));
      }}>
        {copied ? <Text style={[styles.actionText, { color: colors.accent }]}>{copied}</Text> : <Copy size={13} color={colors.muted} />}
      </Pressable>
    </View>
    {wrap ? body : <ScrollView horizontal nestedScrollEnabled keyboardShouldPersistTaps="handled">{body}</ScrollView>}
    {long && <InlineAction label={expanded ? '收起详情' : '展开全文'} colors={colors} onPress={() => setExpanded(!expanded)} />}
  </View>;
}

function openTraceLink(url: string) {
  if (normalizeHTTPLink(url)) void Linking.openURL(url).catch(() => undefined);
}

function PageLink({ url, title, colors }: { url: string; title: string; colors: ChatTheme }) {
  return <Pressable accessibilityRole="link" accessibilityLabel={title} onPress={() => openTraceLink(url)} style={styles.pageLink}>
    <Text numberOfLines={2} style={[styles.pageTitle, { color: colors.accent }]}>{title}</Text>
    <ArrowUpRight size={13} color={colors.muted} />
  </Pressable>;
}

function shortArticleTitle(url: string, hostname: string) {
  const path = new URL(url).pathname.split('/').filter(Boolean).at(-1);
  if (!path) return hostname;
  try { return decodeURIComponent(path).replace(/[-_]+/g, ' '); } catch { return hostname; }
}

function SearchSites({ sites, colors, readyIcons }: { sites: ToolSearchSite[]; colors: ChatTheme; readyIcons: string[] }) {
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState('');
  const [width, setWidth] = useState(0);
  const [positions, setPositions] = useState<Record<string, number>>({});
  if (!sites.length) return null;
  const tops = sites.flatMap(({ hostname }) => positions[hostname] ?? []);
  const rows = [...new Set(tops)].sort((left, right) => left - right);
  const rowLimit = toolSearchSiteRowLimit(width);
  const cutoff = rows[rowLimit];
  const visibleCount = cutoff === undefined ? sites.length : tops.filter((top) => top < cutoff).length;
  const selectedSite = sites.find(({ hostname }) => hostname === selected && (all || cutoff === undefined || (positions[hostname] ?? Infinity) < cutoff));
  const maxHeight = cutoff !== undefined ? cutoff - SITE_GAP : tops.length < sites.length ? rowLimit * (SITE_MIN_HEIGHT + SITE_GAP) - SITE_GAP : undefined;
  const maxWidth = width > 0 ? Math.min(220, width, Math.max(144, (width - SITE_GAP) / 2)) : '100%';
  const resultCount = sites.reduce((count, site) => count + site.sources.length, 0);
  return <View style={styles.stack}>
    <Text style={[styles.sectionLabel, { color: colors.muted }]}>搜索结果 · {sites.length} 个站点 · {resultCount} 篇</Text>
    <View style={[styles.sites, { overflow: 'hidden' }, !all && { maxHeight }]} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {sites.map((site) => {
        const group = site.sources.length > 1;
        const hidden = !all && cutoff !== undefined && (positions[site.hostname] ?? Infinity) >= cutoff;
        const icon = site.iconURL && (site.iconURL.startsWith('data:') || readyIcons.includes(site.iconURL)) ? site.iconURL : undefined;
        const label = toolSearchSiteLabel(site);
        return <Pressable key={site.hostname} accessibilityRole={group ? 'button' : 'link'} accessibilityState={group ? { expanded: selected === site.hostname } : undefined}
          accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'} pointerEvents={hidden ? 'none' : 'auto'}
          accessibilityLabel={group ? `${label}，${site.sources.length} 篇` : label}
          onPress={() => group ? setSelected(selected === site.hostname ? '' : site.hostname) : openTraceLink(site.sources[0].url)}
          onLayout={(event) => { const y = Math.round(event.nativeEvent.layout.y); setPositions((current) => current[site.hostname] === y ? current : { ...current, [site.hostname]: y }); }}
          style={({ pressed }) => [styles.site, { maxWidth, borderColor: colors.border, backgroundColor: pressed || selected === site.hostname ? colors.bubble : colors.surface }]}>
          {icon && <Image source={{ uri: icon, cache: 'force-cache' }} fadeDuration={0} style={styles.icon} />}
          <Text numberOfLines={1} style={[styles.siteTitle, { color: colors.foreground }]}>{label}</Text>
          {group && <Text style={[styles.count, { color: colors.muted }]}>{site.sources.length}</Text>}
          {group && <ChevronDown size={12} color={colors.muted} style={{ transform: [{ rotate: selected === site.hostname ? '180deg' : '0deg' }] }} />}
        </Pressable>;
      })}
    </View>
    {cutoff !== undefined && <InlineAction label={all ? '收起站点' : `展开其余 ${sites.length - visibleCount} 个站点`} expanded={all} colors={colors} onPress={() => setAll(!all)} />}
    {selectedSite && <View style={[styles.articles, { borderColor: colors.border }]}>
      <Text style={[styles.sectionLabel, { color: colors.muted }]}>{selectedSite.label}</Text>
      {selectedSite.sources.map(({ url, title }) => <PageLink key={url} url={url} title={title || shortArticleTitle(url, selectedSite.hostname)} colors={colors} />)}
    </View>}
  </View>;
}

function ToolOmissions({ detail, colors }: { detail: ConversationToolCallDetailResponse | undefined; colors: ChatTheme }) {
  if (!detail) return null;
  const omitted = [
    detail.inputOmitted ? ['输入', detail.inputSizeBytes] : null,
    detail.outputOmitted ? ['输出', detail.outputSizeBytes] : null,
    detail.errorOmitted ? ['错误', detail.errorSizeBytes] : null,
  ];
  return omitted.map((entry) => entry && <Text key={entry[0]} style={[styles.label, { color: colors.muted }]}>{entry[0]}原文过大 · {Number(entry[1]).toLocaleString()} 字节</Text>);
}

export function ToolTraceContent({ call, detail, category, fallback, colors, onImage, readyIcons, assetAccess }: {
  call: ToolTraceCall; detail?: ConversationToolCallDetailResponse; category: ToolResultCategory;
  fallback?: string; colors: ChatTheme; onImage: (uri: string, name: string) => void;
  readyIcons: string[]; assetAccess: TraceAssetAccess;
}) {
  const rawInput = detail?.inputJSON || toolTraceInput(call);
  const rawOutput = detail?.outputJSON || toolTraceOutput(call);
  const input = useMemo(() => toolPresentationInput(parseToolPayload(rawInput), toolTraceCallID(call)), [call, rawInput]);
  const output = useMemo(() => parseToolPayload(rawOutput), [rawOutput]);
  const sites = useMemo(() => category === 'web_search' ? toolTraceSearchSites(call, detail?.outputJSON) : [], [call, category, detail?.outputJSON]);
  const error = detail?.errorJSON || call.error || '';
  const presentation = isToolPayloadRecord(call.output_presentation) ? call.output_presentation : {};
  const narrative = readToolPayloadString(presentation.text);
  let body;

  switch (category) {
    case 'web_search': {
      const queries = collectToolSearchQueries(input, output);
      body = <>
        {queries.length > 0 ? <TraceText label="搜索词" value={queries.join('\n')} colors={colors} />
          : rawInput ? <TraceText label="搜索参数" value={rawInput} colors={colors} /> : null}
        <SearchSites sites={sites} colors={colors} readyIcons={readyIcons} />
        {!sites.length && <TraceText label="搜索结果" value={narrative || rawOutput} colors={colors} />}
      </>;
      break;
    }
    case 'web_read': {
      const links = [...new Set(collectToolStrings(input, ['url', 'uri', 'link', 'href']).map(normalizeHTTPLink).filter(Boolean))];
      const body = collectToolNarrativeText(output) || collectToolStrings(output, ['markdown', 'content', 'text', 'body', 'page_content'], true).join('\n\n') || readToolPayloadString(output) || narrative;
      return <View style={styles.stack}>
        {links.map((url) => <PageLink key={url} url={url} title={new URL(url).hostname + new URL(url).pathname} colors={colors} />)}
        <TraceText label="网页内容" value={body} colors={colors} />
        <TraceText label="错误" value={error} colors={colors} error />
        <ToolOmissions detail={detail} colors={colors} />
      </View>;
    }
    case 'shell':
    case 'code_execution': {
      const kind = category === 'shell' ? 'command' : 'code';
      const code = collectToolStrings(input, [kind, 'script', 'command', 'code'], true)[0] || readToolPayloadString(input);
      const logs = collectToolStrings(output, ['stdout', 'logs', 'output', 'text'], true).join('\n\n') || readToolPayloadString(output);
      const stderr = collectToolStrings(output, ['stderr', 'error'], true).join('\n\n');
      const exit = isToolPayloadRecord(output) ? output.exit_code ?? output.exitCode : undefined;
      body = <>
        <TraceText label={kind === 'command' ? '命令' : '代码'} value={code || rawInput} colors={colors} kind={kind} />
        <TraceText label="输出" value={logs || (!stderr && typeof exit !== 'number' ? rawOutput : '')} colors={colors} kind="output" />
        <TraceText label="标准错误" value={stderr} colors={colors} kind="output" error />
        {typeof exit === 'number' && <Text style={[styles.label, { color: colors.muted }]}>退出码 {exit}</Text>}
      </>;
      break;
    }
    case 'image_generation': {
      const prompt = collectToolStrings(input, ['prompt', 'input', 'text']).join('\n\n');
      const models = collectToolStrings(input, ['model', 'model_name', 'model_id', 'target_model']);
      const images = collectToolImageSources(output);
      body = <>
        {models.length > 0 && <Text style={[styles.label, { color: colors.muted }]}>目标模型 · {models.join(' · ')}</Text>}
        <TraceText label="提示词" value={prompt || rawInput} colors={colors} />
        {images.length > 0 && <View style={styles.sites}>{images.slice(0, 8).map((value, index) => {
          const label = `生成图片 ${index + 1}`;
          const embedded = inlinePictureURI.test(value);
          const uri = embedded ? value : resolveHttpURL(assetAccess.session.origin, value);
          if (!uri) return null;
          return <MessageImageThumbnail key={index} uri={uri} label={label} session={assetAccess.session}
            enabled={assetAccess.previewEnabled} onPress={embedded ? undefined : () => onImage(uri, label)} colors={colors} style={styles.image} fit="contain" />;
        })}</View>}
        {!images.length && <TraceText label="输出" value={narrative || readToolPayloadString(output)} colors={colors} />}
      </>;
      break;
    }
    default:
      body = <>
        <TraceText label="原始输入" value={rawInput} colors={colors} kind="input" />
        <TraceText label="原始输出" value={rawOutput || narrative || fallback || ''} colors={colors} kind="output" />
      </>;
  }
  return <View style={styles.stack}>{body}<TraceText label="错误" value={error} colors={colors} error /><ToolOmissions detail={detail} colors={colors} /></View>;
}

const styles = StyleSheet.create({
  stack: { gap: 7 }, flex: { flex: 1 },
  action: { minHeight: 25, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 3 }, actionText: { fontSize: 12, fontWeight: '500' },
  textBlock: { alignItems: 'stretch', gap: 3, borderLeftWidth: StyleSheet.hairlineWidth, paddingLeft: 8, paddingBottom: 2 },
  textActions: { flexDirection: 'row', gap: 7, alignItems: 'center', minHeight: 25 },
  label: { flex: 1, fontSize: 12, fontWeight: '500', lineHeight: 17 },
  sectionLabel: { fontSize: 12, fontWeight: '500', lineHeight: 17 },
  text: { fontSize: 13, lineHeight: 20 }, monospace: { fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }) },
  sites: { flexDirection: 'row', flexWrap: 'wrap', alignContent: 'flex-start', gap: SITE_GAP },
  site: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: SITE_MIN_HEIGHT, borderWidth: StyleSheet.hairlineWidth, borderRadius: 15, paddingHorizontal: 8 },
  siteTitle: { flexShrink: 1, minWidth: 0, fontSize: 12 }, count: { fontSize: 11, fontVariant: ['tabular-nums'] },
  icon: { width: 13, height: 13, borderRadius: 3 },
  articles: { maxWidth: '100%', borderLeftWidth: StyleSheet.hairlineWidth, paddingLeft: 8, gap: 3 },
  pageLink: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 29, alignSelf: 'flex-start' },
  pageTitle: { flexShrink: 1, fontSize: 13, lineHeight: 18 },
  image: { width: 108, aspectRatio: 1, borderRadius: 8, overflow: 'hidden' },
});
