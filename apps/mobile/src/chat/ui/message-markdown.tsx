import { normalizeUserLineBreaks } from '@deeix/core';
import { decodeHTMLStrict } from 'entities';
import { ExternalLink, FileCode2 } from 'lucide-react-native';
import type { Token, Tokens } from 'marked';
import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';
import type { MobileSession } from '../../session/types';
import type { ChatMessageAttachment } from '../runtime/types';
import { resolveHttpURL } from './chat-web-api';
import type { PanelAnchor } from './controls';
import { fileIDFromContentURL, isImageAttachment } from './message-attachment-source';
import { MessageFormula } from './message-formula';
import { messageSubscriptToken, messageSuperscriptToken, normalizeMessageInlineHTML } from './message-html-table';
import { parseMarkdown, parseStreamingMarkdown, requiresReader, type StreamingMarkdown } from './message-markdown-parse';
import { MessageImageThumbnail } from './message-image-thumbnail';
import { MessageMarkdownTable } from './message-markdown-table';
import { displayMathToken, inlineMathToken, mathFenceLanguage } from './message-math-tokens';
import type { ChatTheme } from './theme';

export const messageBodyFontSize = (delta: number) => 15 + delta;
export const messageBodyLineHeight = (delta: number) => Math.round(24 * messageBodyFontSize(delta) / 15);
const thinkingFontSize = (delta: number) => 13 + delta;
const thinkingLineHeight = (delta: number) => Math.round(20 * thinkingFontSize(delta) / 13);

const assistantHeadings = [[30, 36], [24, 32], [20, 28], [18, 28], [16, 24], [14, 20]] as const;
const userHeadingSizes = [17, 16, 15, 15, 15, 15] as const;

type MarkdownVariant = 'assistant' | 'user' | 'thinking';
type MarkdownHandlers = Pick<MarkdownProps, 'onOpenRich' | 'onImage' | 'onFile'>;
type MarkdownProps = {
  content: string; colors: ChatTheme; origin: string; onOpenRich?: () => void; onImage?: (url: string, label: string, frame?: PanelAnchor) => void;
  session?: MobileSession; previewEnabled?: boolean; attachments?: ChatMessageAttachment[]; onFile?: (attachment: ChatMessageAttachment) => void;
  streaming?: boolean; plain?: boolean; capture?: boolean; fontDelta?: number; fontFamily?: string; fontWeight?: TextStyle['fontWeight'];
  variant?: MarkdownVariant;
};

// A thinking summary usually titles each step with a bold-only line instead of a heading.
function isLeadBlock(token: Token) {
  if (token.type === 'heading') return true;
  if (token.type !== 'paragraph') return false;
  const parts = (token as Tokens.Paragraph).tokens.filter((part) => part.type !== 'text' || part.raw.trim());
  return parts.length === 1 && parts[0].type === 'strong';
}

type RendererOptions = {
  colors: ChatTheme; origin: string; session?: MobileSession; previewEnabled: boolean; attachmentByID: Map<string, ChatMessageAttachment>;
  capture?: boolean; fontDelta: number; fontFamily?: string; fontWeight?: TextStyle['fontWeight']; variant: MarkdownVariant; textWidth?: number;
  handlers: RefObject<MarkdownHandlers>; hasRich: boolean; hasImage: boolean; hasFile: boolean;
};

function createRenderer({ colors, origin, session, previewEnabled, attachmentByID, capture, fontDelta, fontFamily, fontWeight, variant, textWidth,
  handlers, hasRich, hasImage, hasFile }: RendererOptions) {
  const thinking = variant === 'thinking';
  const bodyColor = { color: thinking ? colors.muted : colors.foreground };
  const typography = { fontFamily, fontWeight };
  const bodyFontSize = thinking ? thinkingFontSize(fontDelta) : messageBodyFontSize(fontDelta);
  const bodyLineHeight = thinking ? thinkingLineHeight(fontDelta) : messageBodyLineHeight(fontDelta);
  const prose = [styles.prose, bodyColor, typography, { fontSize: bodyFontSize, lineHeight: bodyLineHeight }];
  const strong = thinking ? { fontWeight: '600' as const, color: colors.foreground }
    : { fontWeight: fontWeight === '700' ? '900' as const : fontWeight === '600' ? '800' as const : '700' as const };
  const openRich = () => handlers.current.onOpenRich?.();
  const hidesRich = (token: Token) => !capture && hasRich && requiresReader(token);

  const inline = (children: Token[], equationWidth = textWidth, fontSize = bodyFontSize): ReactNode => normalizeMessageInlineHTML(children).map((token, index) => {
    switch (token.type) {
      case inlineMathToken: return <MessageFormula key={index} source={token.text} colors={colors} inline maxInlineWidth={equationWidth}
        fontSize={fontSize} capture={capture} onOpenRich={hasRich ? openRich : undefined} />;
      case 'strong': return <Text key={index} style={strong}>{inline((token as Tokens.Strong).tokens, equationWidth, fontSize)}</Text>;
      case 'em': return <Text key={index} style={styles.em}>{inline((token as Tokens.Em).tokens, equationWidth, fontSize)}</Text>;
      case 'del': return <Text key={index} style={styles.del}>{inline((token as Tokens.Del).tokens, equationWidth, fontSize)}</Text>;
      case messageSubscriptToken:
      case messageSuperscriptToken: return <Text key={index} style={{ fontSize: fontSize * .75, verticalAlign: token.type === messageSuperscriptToken ? 'top' : 'bottom' }}>
        {inline(token.tokens ?? [], equationWidth, fontSize * .75)}
      </Text>;
      case 'codespan': return <Text key={index} style={[styles.inlineCode, { color: thinking ? colors.foreground : colors.accent, backgroundColor: colors.bubble, fontSize: fontSize * .85 }]}>
        {'html' in token && token.html ? decodeHTMLStrict(token.text) : token.text}
      </Text>;
      case 'link': {
        const link = token as Tokens.Link;
        const url = capture ? undefined : resolveHttpURL(origin, link.href);
        const fileID = url && hasFile ? fileIDFromContentURL(origin, url) : undefined;
        const open = fileID ? () => handlers.current.onFile?.(attachmentByID.get(fileID) ?? { fileID, fileName: link.text || '附件' })
          : url ? () => void Linking.openURL(url).catch(() => undefined) : undefined;
        return <Text key={index} accessibilityRole={open ? 'link' : undefined} style={{ color: colors.accent, textDecorationLine: 'underline' }} onPress={open}>{inline(link.tokens, equationWidth, fontSize)}</Text>;
      }
      case 'br': return '\n';
      case 'image': return <Text key={index} style={{ color: colors.accent }}>{token.text || '图片'}</Text>;
      case 'escape': return token.text;
      case 'text': {
        if (token.tokens) return <Fragment key={index}>{inline(token.tokens, equationWidth, fontSize)}</Fragment>;
        const text = token.raw.includes('&') ? decodeHTMLStrict(token.raw) : token.text;
        return variant === 'user' ? text : text.replace(/\r?\n/g, ' ');
      }
      default: return token.raw;
    }
  });

  const paragraph = (parts: Token[], key: number) => {
    const nodes: ReactNode[] = [];
    let group: Token[] = [];
    const flush = () => {
      if (group.length) nodes.push(<Text selectable key={nodes.length} style={prose}>{inline(group)}</Text>);
      group = [];
    };
    for (const part of parts) {
      if (part.type !== 'image' || capture || !hasImage || !session) { group.push(part); continue; }
      const image = part as Tokens.Image;
      const url = resolveHttpURL(origin, image.href);
      if (!url) { group.push(part); continue; }
      const fileID = fileIDFromContentURL(origin, url);
      const attachment = fileID ? attachmentByID.get(fileID) : undefined;
      if (attachment && isImageAttachment(attachment)) continue;
      flush();
      const label = image.text || '查看图片';
      nodes.push(<MessageImageThumbnail key={nodes.length} uri={url} session={session} label={label} enabled={previewEnabled}
        onPress={(frame) => handlers.current.onImage?.(url, label, frame)} colors={colors} style={styles.image} fit="contain" />);
    }
    flush();
    return nodes.length > 0 ? <View key={key} style={styles.paragraph}>{nodes}</View> : null;
  };

  const heading = (token: Tokens.Heading, key: number) => {
    if (thinking) return <Text accessibilityRole="header" key={key} selectable style={[prose, strong]}>{inline(token.tokens)}</Text>;
    const [font, line] = assistantHeadings[token.depth - 1] ?? assistantHeadings[5];
    const size = (variant === 'user' ? (userHeadingSizes[token.depth - 1] ?? 15) : font) * bodyFontSize / 15;
    const lineHeight = (variant === 'user' ? 28 : line) * bodyFontSize / 15;
    return <Text accessibilityRole="header" key={key} selectable style={[styles.prose, bodyColor,
      { fontFamily, fontWeight: fontWeight ?? '400', fontSize: size, lineHeight }]}>
      {inline(token.tokens ?? [], undefined, size)}
    </Text>;
  };

  const block = (token: Token, index: number): ReactNode => {
    switch (token.type) {
      case 'space': case 'def': return null;
      case displayMathToken: return <MessageFormula key={index} source={token.text} colors={colors}
        fontSize={bodyFontSize} capture={capture} onOpenRich={hasRich ? openRich : undefined} />;
      case 'paragraph': return paragraph((token as Tokens.Paragraph).tokens, index);
      case 'text': return paragraph(token.tokens ?? [token], index);
      case 'heading': return heading(token as Tokens.Heading, index);
      case 'blockquote': return <View key={index} style={thinking ? undefined : {
        borderStartWidth: variant === 'user' ? 2 : 4, borderStartColor: colors.border, paddingStart: variant === 'user' ? 12 : 16,
      }}>{blocks(token.tokens ?? [])}</View>;
      case 'hr': return <View key={index} style={[styles.rule, { backgroundColor: colors.border }]} />;
      case 'list': {
        const list = token as Tokens.List;
        return <View key={index} style={styles.list}>{list.items.map((item, itemIndex) => (
          <View key={itemIndex} style={[styles.listRow, thinking && styles.thinkingListRow]}>
            <Text style={prose}>{item.task ? (item.checked ? '☑' : '☐') : list.ordered ? `${Number(list.start) + itemIndex}.` : '•'}</Text>
            <View style={styles.listText}>{blocks(item.tokens, list.loose ? 'loose' : 'tight')}</View>
          </View>
        ))}</View>;
      }
      case 'table': return <MessageMarkdownTable key={index} table={token as Tokens.Table} colors={colors} capture={capture}
        fontDelta={fontDelta} fontFamily={fontFamily} fontWeight={fontWeight} renderInline={inline} />;
      case 'code': {
        const code = token as Tokens.Code;
        if (mathFenceLanguage.test(code.lang ?? '')) return <MessageFormula key={index} source={code.text} colors={colors}
          fontSize={bodyFontSize} capture={capture} onOpenRich={hasRich ? openRich : undefined} />;
        if (hidesRich(code)) return null;
        const codeBody = <Text selectable={!capture} style={[styles.codeBody, bodyColor]}>{code.text}</Text>;
        return <View key={index} style={styles.code}>
          {code.lang && <Text style={[styles.codeLabel, { color: colors.muted }]}>{code.lang}</Text>}
          <View style={[styles.codeSurface, thinking && styles.thinkingCodeSurface, { backgroundColor: colors.bubble }]}>
            {capture ? codeBody : <ScrollView horizontal nestedScrollEnabled>{codeBody}</ScrollView>}
          </View>
        </View>;
      }
      case 'html':
        if (/^\s*<br\s*\/?\s*>\s*$/i.test(token.raw)) return <View key={index} style={{ height: bodyLineHeight }} />;
        return hidesRich(token) ? null : <Text key={index} selectable={!capture} style={prose}>{token.raw}</Text>;
      default: return <Text key={index} selectable style={prose}>{token.raw}</Text>;
    }
  };

  const silent = (token: Token) => token.type === 'space' || token.type === 'def' || (token.type === 'code' || token.type === 'html') && hidesRich(token);
  const gap = (previous: Token, token: Token) => {
    if (thinking) return isLeadBlock(token) ? 12 : isLeadBlock(previous) ? 4 : 8;
    if (token.type === 'heading' && variant === 'assistant') return 24;
    if (previous.type === 'heading') return variant === 'assistant' ? 8 : 4;
    return 16;
  };
  // A nested list sits as close to its lead line as its rows sit to each other, as on web, whether or
  // not the list is loose. Otherwise the lead reads as detached from its own children.
  const itemGap = (token: Token, loose: boolean) => token.type === 'list' ? thinking ? 2 : 4 : loose ? 8 : 0;
  const blocks = (children: Token[], item?: 'tight' | 'loose'): ReactNode => {
    let previous: Token | undefined;
    return children.map((token, index) => {
      const node = block(token, index);
      if (node == null) return null;
      const space = !previous ? 0 : item ? itemGap(token, item === 'loose') : gap(previous, token);
      previous = token;
      return space ? <View key={index} style={{ marginTop: space }}>{node}</View> : node;
    });
  };
  return { block, silent, gap };
}

type MarkdownRenderer = ReturnType<typeof createRenderer>;

const MarkdownBlock = memo(function MarkdownBlock({ token, gap, renderer }: { token: Token; gap: number; renderer: MarkdownRenderer }) {
  const node = renderer.block(token, 0);
  if (node == null) return null;
  return gap ? <View style={{ marginTop: gap }}>{node}</View> : node;
});

export const MessageMarkdown = memo(function MessageMarkdown({ content, colors, origin, onOpenRich, onImage, session, previewEnabled = false, attachments, onFile,
  streaming, plain, capture, fontDelta = 0, fontFamily, fontWeight, variant = 'assistant' }: MarkdownProps) {
  const [textWidth, setTextWidth] = useState<number>();
  const stream = useRef<StreamingMarkdown>(undefined);
  const parsed = useMemo(() => {
    if (plain || !content) return undefined;
    try {
      if (streaming) return stream.current = parseStreamingMarkdown(stream.current, content);
      stream.current = undefined;
      return parseMarkdown(variant === 'user' ? normalizeUserLineBreaks(content) : content);
    }
    catch {
      stream.current = undefined;
      return undefined;
    }
  }, [content, plain, streaming, variant]);
  // Callers rebuild these callbacks on every streamed update; reading them through a ref keeps
  // the renderer, and with it every settled block, stable.
  const handlers = useRef<MarkdownHandlers>({ onOpenRich, onImage, onFile });
  useLayoutEffect(() => { handlers.current = { onOpenRich, onImage, onFile }; });
  const hasRich = Boolean(onOpenRich), hasImage = Boolean(onImage), hasFile = Boolean(onFile);
  const attachmentByID = useMemo(() => new Map(attachments?.flatMap((file) => file.fileID ? [[file.fileID, file] as const] : [])), [attachments]);
  const renderer = useMemo(() => createRenderer({
    colors, origin, session, previewEnabled, attachmentByID, capture, fontDelta, fontFamily, fontWeight, variant, textWidth, handlers, hasRich, hasImage, hasFile,
  }), [colors, origin, session, previewEnabled, attachmentByID, capture, fontDelta, fontFamily, fontWeight, variant, textWidth, hasRich, hasImage, hasFile]);
  if (!content) return null;

  const blocks: ReactNode[] = [];
  let previous: Token | undefined;
  parsed?.tokens.forEach((token, index) => {
    if (renderer.silent(token)) return;
    blocks.push(<MarkdownBlock key={index} token={token} gap={previous ? renderer.gap(previous, token) : 0} renderer={renderer} />);
    previous = token;
  });
  const thinking = variant === 'thinking';
  const plainStyle = [styles.prose, { color: thinking ? colors.muted : colors.foreground, fontFamily, fontWeight,
    fontSize: thinking ? thinkingFontSize(fontDelta) : messageBodyFontSize(fontDelta),
    lineHeight: thinking ? thinkingLineHeight(fontDelta) : messageBodyLineHeight(fontDelta) }];

  return <View style={styles.markdown} onLayout={parsed?.hasInlineMath ? ({ nativeEvent }) => {
    const width = Math.floor(nativeEvent.layout.width);
    if (width > 0) setTextWidth(width);
  } : undefined}>
    {parsed ? blocks : <Text selectable style={plainStyle}>{content}</Text>}
    {parsed?.needsReader && !capture && onOpenRich && (
      <Pressable accessibilityRole="button" hitSlop={5} onPress={onOpenRich} style={({ pressed }) => [styles.rich, { borderColor: colors.border, backgroundColor: pressed ? colors.bubble : colors.surface }]}>
        <FileCode2 size={15} strokeWidth={1.7} color={colors.muted} />
        <Text style={[styles.richLabel, { color: colors.foreground }]}>查看完整内容</Text><ExternalLink size={13} strokeWidth={1.7} color={colors.muted} />
      </Pressable>
    )}
  </View>;
});

const styles = StyleSheet.create({
  markdown: { minWidth: 0, maxWidth: '100%' },
  paragraph: { gap: 7 },
  prose: { includeFontPadding: false },
  em: { fontStyle: 'italic' }, del: { textDecorationLine: 'line-through' },
  inlineCode: { fontFamily: 'monospace' },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 2 },
  list: { paddingStart: 4 }, listRow: { flexDirection: 'row', gap: 8, paddingVertical: 4 }, listText: { flex: 1, minWidth: 0 },
  thinkingListRow: { gap: 6, paddingVertical: 1 },
  code: { minWidth: 0, maxWidth: '100%', gap: 8 },
  codeSurface: { borderRadius: 12, padding: 12 }, thinkingCodeSurface: { borderRadius: 8, padding: 8 },
  codeLabel: { fontSize: 11, lineHeight: 16, fontWeight: '500' },
  codeBody: { fontFamily: 'monospace', fontSize: 12, lineHeight: 20, includeFontPadding: false },
  image: { width: '100%', maxWidth: 380, height: 175 },
  rich: { flexDirection: 'row', alignSelf: 'flex-start', alignItems: 'center', marginTop: 8, gap: 6, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, minHeight: 34, paddingHorizontal: 10 }, richLabel: { fontSize: 13, fontWeight: '500' },
});
