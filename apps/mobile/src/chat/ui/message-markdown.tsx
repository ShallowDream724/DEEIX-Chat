import { normalizeUserLineBreaks } from '@deeix/core';
import { decodeHTMLStrict } from 'entities';
import { ExternalLink, FileCode2 } from 'lucide-react-native';
import { Marked, type Token, type Tokens } from 'marked';
import { Fragment, memo, useMemo, useState, type ReactNode } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';
import type { MobileSession } from '../../session/types';
import type { ChatMessageAttachment } from '../runtime/types';
import { resolveHttpURL } from './chat-web-api';
import type { PanelAnchor } from './controls';
import { fileIDFromContentURL, isImageAttachment } from './message-attachment-source';
import { MessageFormula } from './message-formula';
import { messageHTMLTableExtension, messageSubscriptToken, messageSuperscriptToken, normalizeMessageInlineHTML } from './message-html-table';
import { MessageImageThumbnail } from './message-image-thumbnail';
import { MessageMarkdownTable } from './message-markdown-table';
import { displayMathToken, inlineMathToken, mathFenceLanguage, messageMathExtensions, messageMathTables } from './message-math-tokens';
import type { ChatTheme } from './theme';

const richFence = /^(?:mermaid|html(?:-visual)?|deeix-ui|deeix-widget)(?:\s|$)/i;
const richHTML = /<\/?(?:svg|math|table|script|iframe|details|div|section)\b/i;
const messageMarkdown = new Marked({ gfm: true, extensions: [...messageMathExtensions(), messageHTMLTableExtension()] }, messageMathTables);

function requiresReader(token: Token) {
  return token.type === 'code' && richFence.test(token.lang ?? '') || token.type === 'html' && richHTML.test(token.raw);
}

export const messageBodyFontSize = (delta: number) => 15 + delta;
export const messageBodyLineHeight = (delta: number) => Math.round(24 * messageBodyFontSize(delta) / 15);

const assistantHeadings = [[30, 36], [24, 32], [20, 28], [18, 28], [16, 24], [14, 20]] as const;
const userHeadingSizes = [17, 16, 15, 15, 15, 15] as const;

type MarkdownProps = {
  content: string; colors: ChatTheme; origin: string; onOpenRich?: () => void; onImage?: (url: string, label: string, frame?: PanelAnchor) => void;
  session?: MobileSession; previewEnabled?: boolean; attachments?: ChatMessageAttachment[]; onFile?: (attachment: ChatMessageAttachment) => void;
  streaming?: boolean; plain?: boolean; capture?: boolean; fontDelta?: number; fontFamily?: string; fontWeight?: TextStyle['fontWeight'];
  variant?: 'assistant' | 'user';
};

export const MessageMarkdown = memo(function MessageMarkdown({ content, colors, origin, onOpenRich, onImage, session, previewEnabled = false, attachments, onFile,
  streaming, plain, capture, fontDelta = 0, fontFamily, fontWeight, variant = 'assistant' }: MarkdownProps) {
  const [textWidth, setTextWidth] = useState<number>();
  const parsed = useMemo(() => {
    if (plain || streaming || !content) return undefined;
    try {
      const tokens = messageMarkdown.lexer(variant === 'user' ? normalizeUserLineBreaks(content) : content);
      let needsReader = false;
      let hasInlineMath = false;
      messageMarkdown.walkTokens(tokens, (token) => {
        if (requiresReader(token)) needsReader = true;
        else if (token.type === inlineMathToken) hasInlineMath = true;
      });
      return { tokens, needsReader, hasInlineMath };
    }
    catch { return undefined; }
  }, [content, plain, streaming, variant]);
  const attachmentByID = useMemo(() => new Map(attachments?.filter((file) => file.fileID).map((file) => [file.fileID, file])), [attachments]);
  if (!content) return null;
  const bodyColor = { color: colors.foreground };
  const typography = { fontFamily, fontWeight };
  const bodyFontSize = messageBodyFontSize(fontDelta);
  const prose = [styles.prose, bodyColor, typography, { fontSize: bodyFontSize, lineHeight: messageBodyLineHeight(fontDelta) }];
  const strongWeight = fontWeight === '700' ? '900' : fontWeight === '600' ? '800' : '700';
  const inline = (children: Token[], equationWidth = textWidth, fontSize = bodyFontSize): ReactNode => normalizeMessageInlineHTML(children).map((token, index) => {
    switch (token.type) {
      case inlineMathToken: return <MessageFormula key={index} source={token.text} colors={colors} inline maxInlineWidth={equationWidth}
        fontSize={fontSize} capture={capture} onOpenRich={onOpenRich} />;
      case 'strong': return <Text key={index} style={{ fontWeight: strongWeight }}>{inline((token as Tokens.Strong).tokens, equationWidth, fontSize)}</Text>;
      case 'em': return <Text key={index} style={styles.em}>{inline((token as Tokens.Em).tokens, equationWidth, fontSize)}</Text>;
      case 'del': return <Text key={index} style={styles.del}>{inline((token as Tokens.Del).tokens, equationWidth, fontSize)}</Text>;
      case messageSubscriptToken:
      case messageSuperscriptToken: return <Text key={index} style={{ fontSize: fontSize * .75, verticalAlign: token.type === messageSuperscriptToken ? 'top' : 'bottom' }}>
        {inline(token.tokens ?? [], equationWidth, fontSize * .75)}
      </Text>;
      case 'codespan': return <Text key={index} style={[styles.inlineCode, { color: colors.accent, backgroundColor: colors.bubble, fontSize: fontSize * .85 }]}>
        {'html' in token && token.html ? decodeHTMLStrict(token.text) : token.text}
      </Text>;
      case 'link': {
        const link = token as Tokens.Link;
        const url = capture ? undefined : resolveHttpURL(origin, link.href);
        const fileID = url && onFile ? fileIDFromContentURL(origin, url) : undefined;
        const open = fileID && onFile ? () => onFile(attachmentByID.get(fileID) ?? { fileID, fileName: link.text || '附件' })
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
      if (part.type !== 'image' || capture || !onImage || !session) { group.push(part); continue; }
      const image = part as Tokens.Image;
      const url = resolveHttpURL(origin, image.href);
      if (!url) { group.push(part); continue; }
      const fileID = fileIDFromContentURL(origin, url);
      const attachment = fileID ? attachmentByID.get(fileID) : undefined;
      if (attachment && isImageAttachment(attachment)) continue;
      flush();
      const label = image.text || '查看图片';
      nodes.push(<MessageImageThumbnail key={nodes.length} uri={url} session={session} label={label} enabled={previewEnabled}
        onPress={(frame) => onImage(url, label, frame)} colors={colors} style={styles.image} fit="contain" />);
    }
    flush();
    return nodes.length > 0 ? <View key={key} style={styles.paragraph}>{nodes}</View> : null;
  };

  const renderBlock = (token: Token, index: number): ReactNode => {
    switch (token.type) {
      case 'space': case 'def': return null;
      case displayMathToken: return <MessageFormula key={index} source={token.text} colors={colors}
        fontSize={bodyFontSize} capture={capture} onOpenRich={onOpenRich} />;
      case 'paragraph': return paragraph((token as Tokens.Paragraph).tokens, index);
      case 'text': return paragraph(token.tokens ?? [token], index);
      case 'heading': {
        const [font, line] = assistantHeadings[token.depth - 1] ?? assistantHeadings[5];
        const size = (variant === 'user' ? (userHeadingSizes[token.depth - 1] ?? 15) : font) * bodyFontSize / 15;
        const lineHeight = (variant === 'user' ? 28 : line) * bodyFontSize / 15;
        return <Text accessibilityRole="header" key={index} selectable style={[styles.prose, bodyColor,
          { fontFamily, fontWeight: fontWeight ?? '400', fontSize: size, lineHeight }]}>
          {inline(token.tokens ?? [], undefined, size)}
        </Text>;
      }
      case 'blockquote': return <View key={index} style={{
        borderStartWidth: variant === 'user' ? 2 : 4, borderStartColor: colors.border, paddingStart: variant === 'user' ? 12 : 16,
      }}>{blocks(token.tokens ?? [])}</View>;
      case 'hr': return <View key={index} style={[styles.rule, { backgroundColor: colors.border }]} />;
      case 'list': {
        const list = token as Tokens.List;
        return <View key={index} style={styles.list}>{list.items.map((item, itemIndex) => (
          <View key={itemIndex} style={styles.listRow}>
            <Text style={prose}>{item.task ? (item.checked ? '☑' : '☐') : list.ordered ? `${Number(list.start) + itemIndex}.` : '•'}</Text>
            <View style={styles.listText}>{blocks(item.tokens, !list.loose)}</View>
          </View>
        ))}</View>;
      }
      case 'table': return <MessageMarkdownTable key={index} table={token as Tokens.Table} colors={colors} capture={capture}
        fontDelta={fontDelta} fontFamily={fontFamily} fontWeight={fontWeight} renderInline={inline} />;
      case 'code': {
        const code = token as Tokens.Code;
        if (mathFenceLanguage.test(code.lang ?? '')) return <MessageFormula key={index} source={code.text} colors={colors}
          fontSize={bodyFontSize} capture={capture} onOpenRich={onOpenRich} />;
        if (!capture && onOpenRich && requiresReader(code)) return null;
        const codeBody = <Text selectable={!capture} style={[styles.codeBody, bodyColor]}>{code.text}</Text>;
        return <View key={index} style={styles.code}>
          {code.lang && <Text style={[styles.codeLabel, { color: colors.muted }]}>{code.lang}</Text>}
          <View style={[styles.codeSurface, { backgroundColor: colors.bubble }]}>
            {capture ? codeBody : <ScrollView horizontal nestedScrollEnabled>{codeBody}</ScrollView>}
          </View>
        </View>;
      }
      case 'html':
        if (/^\s*<br\s*\/?\s*>\s*$/i.test(token.raw)) return <View key={index} style={{ height: messageBodyLineHeight(fontDelta) }} />;
        return !capture && onOpenRich && requiresReader(token) ? null : <Text key={index} selectable={!capture} style={prose}>{token.raw}</Text>;
      default: return <Text key={index} selectable style={prose}>{token.raw}</Text>;
    }
  };
  const blocks = (children: Token[], tight = false): ReactNode => {
    let previous: Token | undefined;
    return children.map((token, index) => {
      const block = renderBlock(token, index);
      if (block == null) return null;
      let gap = 0;
      if (previous && !tight) {
        if (token.type === 'heading' && variant === 'assistant') gap = 24;
        else if (previous.type === 'heading') gap = variant === 'assistant' ? 8 : 4;
        else gap = 16;
      }
      previous = token;
      return gap ? <View key={index} style={{ marginTop: gap }}>{block}</View> : block;
    });
  };

  return <View style={styles.markdown} onLayout={parsed?.hasInlineMath ? ({ nativeEvent }) => {
    const width = Math.floor(nativeEvent.layout.width);
    if (width > 0) setTextWidth(width);
  } : undefined}>
    {parsed ? blocks(parsed.tokens) : <Text selectable style={prose}>{content}</Text>}
    {parsed?.needsReader && !capture && onOpenRich && (
      <Pressable accessibilityRole="button" onPress={onOpenRich} style={({ pressed }) => [styles.rich, { borderColor: colors.border, backgroundColor: pressed ? colors.bubble : colors.surface }]}>
        <FileCode2 size={16} strokeWidth={1.7} color={colors.muted} />
        <Text style={[styles.richLabel, bodyColor]}>查看完整内容</Text><ExternalLink size={14} strokeWidth={1.7} color={colors.muted} />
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
  code: { minWidth: 0, maxWidth: '100%', gap: 8 },
  codeSurface: { borderRadius: 12, padding: 12 },
  codeLabel: { fontSize: 11, lineHeight: 16, fontWeight: '500' },
  codeBody: { fontFamily: 'monospace', fontSize: 12, lineHeight: 20, includeFontPadding: false },
  image: { width: '100%', maxWidth: 380, height: 175 },
  rich: { flexDirection: 'row', alignSelf: 'flex-start', alignItems: 'center', marginTop: 8, gap: 7, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, minHeight: 42, paddingHorizontal: 10 }, richLabel: { fontSize: 13, fontWeight: '500' },
});
