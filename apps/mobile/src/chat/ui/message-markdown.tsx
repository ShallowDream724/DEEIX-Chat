import { ExternalLink, FileCode2 } from 'lucide-react-native';
import { Marked, type Token, type Tokens } from 'marked';
import { Fragment, memo, useMemo, type ReactNode } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';
import type { MobileSession } from '../../session/types';
import type { ChatMessageAttachment } from '../runtime/types';
import { resolveHttpURL } from './chat-web-api';
import type { PanelAnchor } from './controls';
import { fileIDFromContentURL, isImageAttachment } from './message-attachment-source';
import { MessageFormula } from './message-formula';
import { MessageImageThumbnail } from './message-image-thumbnail';
import { displayMathToken, inlineMathToken, mathFenceLanguage, messageMathExtensions } from './message-math-tokens';
import type { ChatTheme } from './theme';

const richSyntax = /^\s*(?:`{3,}|~{3,})\s*(?:mermaid|html(?:-visual)?|deeix-ui|deeix-widget)\b|<\/?(?:svg|math|table|script|iframe|details|div|section)\b/im;
const messageMarkdown = new Marked({ gfm: true, extensions: messageMathExtensions() });

export function hasRichMarkdown(content: string) {
  return richSyntax.test(content);
}

type MarkdownProps = {
  content: string; colors: ChatTheme; origin: string; onOpenRich?: () => void; onImage?: (url: string, label: string, frame?: PanelAnchor) => void;
  session?: MobileSession; previewEnabled?: boolean; attachments?: ChatMessageAttachment[]; onFile?: (attachment: ChatMessageAttachment) => void;
  streaming?: boolean; plain?: boolean; capture?: boolean; fontDelta?: number; fontFamily?: string; fontWeight?: TextStyle['fontWeight'];
};

export const MessageMarkdown = memo(function MessageMarkdown({ content, colors, origin, onOpenRich, onImage, session, previewEnabled = false, attachments, onFile,
  streaming, plain, capture, fontDelta = 0, fontFamily, fontWeight }: MarkdownProps) {
  const tokens = useMemo(() => {
    if (plain || streaming || !content) return undefined;
    try { return messageMarkdown.lexer(content); }
    catch { return undefined; }
  }, [content, plain, streaming]);
  const attachmentByID = useMemo(() => new Map(attachments?.filter((file) => file.fileID).map((file) => [file.fileID, file])), [attachments]);
  if (!content) return null;
  const bodyColor = { color: colors.foreground };
  const typography = { fontFamily, fontWeight };
  const prose = [styles.prose, bodyColor, typography, { fontSize: 16 + fontDelta, lineHeight: 27 + fontDelta }];
  const inline = (children: Token[], equationWidth?: number): ReactNode => children.map((token, index) => {
    switch (token.type) {
      case inlineMathToken: return <MessageFormula key={index} source={token.text} colors={colors} inline maxInlineWidth={equationWidth} />;
      case 'strong': return <Text key={index} style={styles.strong}>{inline((token as Tokens.Strong).tokens, equationWidth)}</Text>;
      case 'em': return <Text key={index} style={styles.em}>{inline((token as Tokens.Em).tokens, equationWidth)}</Text>;
      case 'del': return <Text key={index} style={styles.del}>{inline((token as Tokens.Del).tokens, equationWidth)}</Text>;
      case 'codespan': return <Text key={index} style={[styles.inlineCode, { backgroundColor: colors.bubble }]}>{token.text}</Text>;
      case 'link': {
        const link = token as Tokens.Link;
        const url = capture ? undefined : resolveHttpURL(origin, link.href);
        const fileID = url && onFile ? fileIDFromContentURL(origin, url) : undefined;
        const open = fileID && onFile ? () => onFile(attachmentByID.get(fileID) ?? { fileID, fileName: link.text || '附件' })
          : url ? () => void Linking.openURL(url).catch(() => undefined) : undefined;
        return <Text key={index} accessibilityRole={open ? 'link' : undefined} style={{ color: colors.accent, textDecorationLine: 'underline' }} onPress={open}>{inline(link.tokens, equationWidth)}</Text>;
      }
      case 'br': return '\n';
      case 'image': return <Text key={index} style={{ color: colors.accent }}>{token.text || '图片'}</Text>;
      case 'escape': return token.text;
      case 'text': return token.tokens ? <Fragment key={index}>{inline(token.tokens, equationWidth)}</Fragment> : token.text;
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

  const blocks = (children: Token[]): ReactNode => children.map((token, index) => {
    switch (token.type) {
      case 'space': case 'def': return null;
      case displayMathToken: return <MessageFormula key={index} source={token.text} colors={colors} />;
      case 'paragraph': return paragraph((token as Tokens.Paragraph).tokens, index);
      case 'text': return paragraph(token.tokens ?? [token], index);
      case 'heading': return <Text accessibilityRole="header" key={index} selectable style={[styles.heading, bodyColor, { fontFamily, fontSize: (token.depth < 3 ? 19 : 17) + fontDelta }]}>{inline(token.tokens ?? [])}</Text>;
      case 'blockquote': return <View key={index} style={[styles.quote, { borderLeftColor: colors.border }]}>{blocks(token.tokens ?? [])}</View>;
      case 'hr': return <View key={index} style={[styles.rule, { backgroundColor: colors.border }]} />;
      case 'list': {
        const list = token as Tokens.List;
        return <View key={index} style={styles.list}>{list.items.map((item, itemIndex) => (
          <View key={itemIndex} style={styles.listRow}>
            <Text style={[styles.prose, { color: colors.muted }]}>{item.task ? (item.checked ? '☑' : '☐') : list.ordered ? `${Number(list.start) + itemIndex}.` : '•'}</Text>
            <View style={styles.listText}>{blocks(item.tokens)}</View>
          </View>
        ))}</View>;
      }
      case 'table': {
        const table = token as Tokens.Table;
        if (capture) return <View key={index} style={[styles.table, { borderColor: colors.border }]}>
          {[table.header, ...table.rows].map((row, rowIndex) => (
            <View key={rowIndex} style={[styles.tableRow, { backgroundColor: rowIndex === 0 ? colors.bubble : colors.surface, borderBottomColor: colors.border }]}>
              {row.map((cell, cellIndex) => <Text key={cellIndex} style={[styles.cell, styles.captureCell, bodyColor, rowIndex === 0 && styles.strong]}>{inline(cell.tokens, 90)}</Text>)}
            </View>
          ))}</View>;
        return <ScrollView key={index} horizontal nestedScrollEnabled style={[styles.table, { borderColor: colors.border }]}>
          <View>{[table.header, ...table.rows].map((row, rowIndex) => (
            <View key={rowIndex} style={[styles.tableRow, { backgroundColor: rowIndex === 0 ? colors.bubble : colors.surface, borderBottomColor: colors.border }]}>
              {row.map((cell, cellIndex) => <Text key={cellIndex} selectable style={[styles.cell, bodyColor, rowIndex === 0 && styles.strong]}>{inline(cell.tokens, 121)}</Text>)}
            </View>
          ))}</View>
        </ScrollView>;
      }
      case 'code': {
        const code = token as Tokens.Code;
        if (mathFenceLanguage.test(code.lang ?? '')) return <MessageFormula key={index} source={code.text} colors={colors} />;
        if (!capture && /^(?:mermaid|html(?:-visual)?|deeix-ui|deeix-widget)(?:\s|$)/i.test(code.lang ?? '')) return null;
        const codeBody = <Text selectable={!capture} style={[styles.codeBody, bodyColor]}>{code.text}</Text>;
        return <View key={index} style={[styles.code, { backgroundColor: colors.bubble, borderColor: colors.border }]}>
          {code.lang && <Text style={[styles.codeLabel, { color: colors.muted }]}>{code.lang}</Text>}
          {capture ? codeBody : <ScrollView horizontal nestedScrollEnabled>{codeBody}</ScrollView>}
        </View>;
      }
      case 'html': return !capture && hasRichMarkdown(token.raw) ? null : <Text key={index} selectable={!capture} style={prose}>{token.raw}</Text>;
      default: return <Text key={index} selectable style={prose}>{token.raw}</Text>;
    }
  });

  return <View style={styles.markdown}>
    {tokens ? blocks(tokens) : <Text selectable style={prose}>{content}</Text>}
    {!plain && !streaming && !capture && onOpenRich && hasRichMarkdown(content) && (
      <Pressable accessibilityRole="button" onPress={onOpenRich} style={({ pressed }) => [styles.rich, { borderColor: colors.border, backgroundColor: pressed ? colors.bubble : colors.surface }]}>
        <FileCode2 size={16} strokeWidth={1.7} color={colors.muted} />
        <Text style={[styles.richLabel, bodyColor]}>查看完整内容</Text><ExternalLink size={14} strokeWidth={1.7} color={colors.muted} />
      </Pressable>
    )}
  </View>;
});

const styles = StyleSheet.create({
  markdown: { gap: 11 },
  paragraph: { gap: 7 },
  prose: { fontSize: 16, lineHeight: 27 },
  heading: { fontWeight: '700', lineHeight: 27 },
  strong: { fontWeight: '700' }, em: { fontStyle: 'italic' }, del: { textDecorationLine: 'line-through' },
  inlineCode: { fontFamily: 'monospace', fontSize: 14 },
  quote: { borderLeftWidth: 2, paddingLeft: 11, gap: 8 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 2 },
  list: { gap: 4 }, listRow: { flexDirection: 'row', gap: 9 }, listText: { flex: 1, gap: 5 },
  table: { flexGrow: 0, borderWidth: StyleSheet.hairlineWidth, borderRadius: 7 }, tableRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth }, cell: { width: 145, paddingHorizontal: 9, paddingVertical: 7, fontSize: 14, lineHeight: 21 },
  captureCell: { width: undefined, flex: 1, flexBasis: 0, paddingHorizontal: 4, fontSize: 12, lineHeight: 17 },
  code: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8 }, codeLabel: { paddingTop: 8, paddingHorizontal: 10, fontSize: 12 }, codeBody: { fontFamily: 'monospace', fontSize: 13, lineHeight: 21, padding: 10 },
  image: { width: '100%', maxWidth: 380, height: 175 },
  rich: { flexDirection: 'row', alignSelf: 'flex-start', alignItems: 'center', gap: 7, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, minHeight: 42, paddingHorizontal: 10 }, richLabel: { fontSize: 13, fontWeight: '500' },
});
