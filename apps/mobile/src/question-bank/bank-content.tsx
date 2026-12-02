import { randomUUID } from 'expo-crypto';
import { EncodingType, File, Paths } from 'expo-file-system';
import { fetch as nativeFetch } from 'expo/fetch';
import { Marked, type Token } from 'marked';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import { clearCacheFile } from '../chat/ui/cache-file';
import { MessageFormula } from '../chat/ui/message-formula';
import { displayMathToken, inlineMathToken, messageMathExtensions } from '../chat/ui/message-math-tokens';
import type { ChatLocalAttachment } from '../chat/runtime/types';
import type { ChatTheme } from '../theme/mobile-theme';
import type { QuestionBankCandidate } from './client';

type ContentPart = { text: string } | { uri: string; alt: string };

const markdown = new Marked({ gfm: true, extensions: messageMathExtensions() });
const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', minus: '−', times: '×', divide: '÷', plusmn: '±',
  le: '≤', ge: '≥', ne: '≠', hellip: '…', deg: '°', middot: '·', pi: 'π', radic: '√', infin: '∞',
};
const blockTags = new Set(['article', 'aside', 'blockquote', 'br', 'div', 'hr', 'li', 'ol', 'p', 'section', 'table', 'ul', 'tr', ...Array.from({ length: 6 }, (_, index) => `h${index + 1}`)]);
const imageLimit = 8 * 1024 * 1024;
const imageTypes: Record<string, string> = {
  'image/apng': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/x-png': 'png',
  'image/bmp': 'bmp', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'application/octet-stream': 'bin',
};

function decodeEntities(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? whole;
    const hex = entity[1]?.toLowerCase() === 'x';
    const value = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return value > 0 && value <= 0x10ffff && (value < 0xd800 || value > 0xdfff) ? String.fromCodePoint(value) : whole;
  });
}

function imageURI(source: string) {
  if (!source || source.length > imageLimit) return '';
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/=\s]+$/i.test(source)) return source;
  try {
    const url = new URL(source, 'https://yun.139.com');
    const publicHost = /^[a-z\d]+(?:[a-z\d-]*\.)+[a-z]{2,}$/i.test(url.hostname) &&
      !/\.(?:local|lan|internal|test|localhost|example|invalid|onion|home)$/i.test(url.hostname);
    if (!publicHost || url.username || url.password || url.port || !['https:', 'http:'].includes(url.protocol)) return '';
    url.protocol = 'https:';
    url.hash = '';
    return url.href;
  } catch { return ''; }
}

function parseContent(content: string): ContentPart[] {
  const source = content.replace(/<!--[^]*?(?:-->|$)|<(script|style|iframe|template|object|svg|noscript)\b[^>]*>[^]*?(?:<\/\1\s*>|$)/gi, '');
  const tags = /<\/?([a-z][a-z0-9]*)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi;
  const parts: ContentPart[] = [];
  let text = '';
  let offset = 0;
  const flush = () => {
    const value = decodeEntities(text).trim();
    if (value) parts.push({ text: value });
    text = '';
  };
  for (const tag of source.matchAll(tags)) {
    text += source.slice(offset, tag.index);
    offset = tag.index + tag[0].length;
    const name = tag[1].toLowerCase();
    if (name === 'img' && !tag[0].startsWith('</')) {
      const attrs = new Map<string, string>();
      const pairs = /\s+([a-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
      for (const match of tag[0].matchAll(pairs)) attrs.set(match[1].toLowerCase(), decodeEntities(match[2] ?? match[3] ?? match[4]));
      const uri = imageURI(attrs.get('src')?.trim() || attrs.get('data-src')?.trim() || '');
      const alt = attrs.get('alt')?.trim() || '题库配图';
      flush();
      parts.push({ uri, alt });
    } else if (name === 'b' || name === 'strong') text += '**';
    else if (name === 'em' || name === 'i') text += '*';
    else if (name === 'sup') text += tag[0].startsWith('</') ? ')' : '^(';
    else if (name === 'sub') text += tag[0].startsWith('</') ? ')' : '_(';
    else if (name === 'td' || name === 'th') text += ' ';
    else if (blockTags.has(name)) text += name === 'li' && !tag[0].startsWith('</') ? '\n- ' : name === 'br' ? '  \n' : '\n';
  }
  text += source.slice(offset);
  flush();
  return parts;
}

export function questionBankFollowupContext(candidate: QuestionBankCandidate) {
  const imageURLs: string[] = [];
  const collect = (field: string) => parseContent(field).map((part) => {
    if ('text' in part) return part.text;
    if (!part.uri) return `[${part.alt}]`;
    if (!imageURLs.includes(part.uri)) imageURLs.push(part.uri);
    return `[题库配图 ${imageURLs.indexOf(part.uri) + 1}]`;
  }).join('\n');
  return {
    questionContent: collect(candidate.questionContent),
    questionAnswer: collect(candidate.questionAnswer),
    questionAnalysis: collect(candidate.questionAnalysis),
    imageURLs,
  };
}

async function downloadImage(uri: string, signal: AbortSignal) {
  const response = await nativeFetch(uri, { signal, credentials: 'omit', redirect: 'error' });
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  const extension = type ? imageTypes[type] : 'bin';
  if (!response.ok || !extension || !response.body || Number(response.headers.get('content-length')) > imageLimit) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error('图片不可用');
  }
  const file = new File(Paths.cache, `deeix-question-image-${randomUUID()}.${extension}`);
  try {
    file.create();
    const handle = file.open();
    const reader = response.body.getReader();
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (signal.aborted || bytes > imageLimit) throw new Error('图片不可用');
        handle.writeBytes(value);
      }
      if (signal.aborted || !bytes) throw new Error('图片不可用');
    } finally {
      handle.close();
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    return file;
  } catch (error) {
    clearCacheFile(file);
    throw error;
  }
}

function imageFileType(file: File) {
  const handle = file.open();
  const header = (() => {
    try { return handle.readBytes(12); } finally { handle.close(); }
  })();
  const signature = Array.from(header, (byte) => String.fromCharCode(byte)).join('');
  if (header[0] === 0xff && header[1] === 0xd8) return { extension: 'jpg', mimeType: 'image/jpeg' };
  if (header[0] === 0x89 && signature.startsWith('PNG\r\n\x1a\n', 1)) return { extension: 'png', mimeType: 'image/png' };
  if (signature.startsWith('RIFF') && signature.slice(8) === 'WEBP') return { extension: 'webp', mimeType: 'image/webp' };
  if (signature.startsWith('GIF8')) return { extension: 'gif', mimeType: 'image/gif' };
  return undefined;
}

export async function prepareQuestionBankFollowupImages(imageURLs: readonly string[], signal: AbortSignal) {
  const files: File[] = [];
  const attachments: ChatLocalAttachment[] = [];
  const dispose = () => files.forEach(clearCacheFile);
  try {
    for (const [index, source] of imageURLs.entries()) {
      if (signal.aborted) throw signal.reason ?? new Error('已取消准备题库配图。');
      const uri = imageURI(source);
      if (!uri) continue;
      let file: File | undefined;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      const timeout = setTimeout(cancel, 30_000);
      signal.addEventListener('abort', cancel, { once: true });
      try {
        if (uri.startsWith('data:')) {
          file = new File(Paths.cache, `deeix-question-image-${randomUUID()}.bin`);
          file.create();
          file.write(uri.slice(uri.indexOf(',') + 1), { encoding: EncodingType.Base64 });
        } else {
          file = await downloadImage(uri, controller.signal);
        }
        const format = imageFileType(file);
        if (!format) continue;
        attachments.push({ uri: file.uri, name: `题库配图-${index + 1}.${format.extension}`, mimeType: format.mimeType, size: file.size });
        files.push(file);
        file = undefined;
      } catch {
        // Keep text and the other readable figures if one figure is unavailable.
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', cancel);
        clearCacheFile(file);
      }
    }
    if (signal.aborted) throw signal.reason ?? new Error('已取消准备题库配图。');
    return { attachments, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

function BankImage({ uri, alt, colors }: { uri: string; alt: string; colors: ChatTheme }) {
  const [state, setState] = useState<{ source?: string; failed?: boolean; ratio?: number }>({});
  useEffect(() => {
    if (!uri) { setState({ failed: true }); return; }
    if (uri.startsWith('data:')) { setState({ source: uri }); return; }
    setState({});
    const controller = new AbortController();
    const timeout = setTimeout(() => { controller.abort(); setState({ failed: true }); }, 30_000);
    let cached: File | undefined;
    void downloadImage(uri, controller.signal).then((file) => {
      if (controller.signal.aborted) { clearCacheFile(file); return; }
      cached = file;
      setState({ source: file.uri });
    }).catch(() => {
      if (!controller.signal.aborted) setState({ failed: true });
    }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); clearCacheFile(cached); };
  }, [uri]);
  if (state.failed) return <Text style={[styles.paragraph, { color: colors.muted }]}>{alt}暂时无法加载</Text>;
  if (!state.source) return <ActivityIndicator accessibilityLabel="正在加载题库配图" color={colors.muted} style={{ height: 56 }} />;
  return <Image accessible accessibilityLabel={alt} source={{ uri: state.source }} resizeMode="contain"
    onLoad={(event) => {
      const { width, height } = event.nativeEvent.source;
      setState((current) => width > 0 && height > 0 ? { ...current, ratio: width / height } : current);
    }} onError={() => setState({ failed: true })}
    style={{ width: '100%', aspectRatio: state.ratio || 3, maxHeight: 440, backgroundColor: '#fff', borderRadius: 4 }} />;
}

function InlineTokens({ tokens, colors }: { tokens: Token[]; colors: ChatTheme }): ReactNode {
  return tokens.map((token, index) => {
    switch (token.type) {
      case inlineMathToken: return <MessageFormula key={index} source={token.text} colors={colors} inline />;
      case 'br': return '\n';
      case 'image': return token.text;
      case 'html': case 'def': return null;
      case 'strong': case 'em': case 'del': case 'link': case 'text':
        return token.tokens ? <Text key={index} style={token.type === 'strong' ? styles.strong : token.type === 'em' ? styles.em : undefined}>
          <InlineTokens tokens={token.tokens} colors={colors} />
        </Text> : decodeEntities(token.text ?? token.raw);
      default: return decodeEntities('text' in token ? token.text ?? token.raw : token.raw);
    }
  });
}

function ReadOnlyMarkdown({ text, colors }: { text: string; colors: ChatTheme }) {
  const tokens = useMemo(() => { try { return markdown.lexer(text); } catch { return []; } }, [text]);
  const paragraph = (children: ReactNode, key: number, strong = false) => <Text key={key} selectable style={[styles.paragraph, { color: colors.foreground }, strong && styles.strong]}>{children}</Text>;
  const blocks = (children: Token[]): ReactNode => children.map((token, index) => {
    switch (token.type) {
      case 'space': case 'html': case 'def': return null;
      case displayMathToken: return <MessageFormula key={index} source={token.text} colors={colors} />;
      case 'paragraph': case 'heading': case 'text': return paragraph(token.tokens ? <InlineTokens tokens={token.tokens} colors={colors} /> : token.text, index, token.type === 'heading');
      case 'blockquote': return <View key={index} style={styles.inset}>{blocks(token.tokens ?? [])}</View>;
      case 'list': return <View key={index} style={styles.flow}>{token.items.map((item: { tokens: Token[] }, itemIndex: number) => (
        <View key={itemIndex} style={styles.listRow}>
          <Text style={[styles.paragraph, { color: colors.muted }]}>{token.ordered ? `${Number(token.start) + itemIndex}.` : '•'}</Text>
          <View style={styles.listContent}>{blocks(item.tokens)}</View>
        </View>
      ))}</View>;
      default: return paragraph('text' in token ? token.text ?? token.raw : token.raw, index);
    }
  });
  return <View style={styles.flow}>{tokens.length ? blocks(tokens) : paragraph(text, 0)}</View>;
}

export function QuestionBankContent({ content, colors }: { content: string; colors: ChatTheme }) {
  const parts = useMemo(() => parseContent(content), [content]);
  return <View style={styles.flow}>{parts.map((part, index) => 'text' in part
    ? <ReadOnlyMarkdown key={index} text={part.text} colors={colors} />
    : <BankImage key={index} uri={part.uri} alt={part.alt} colors={colors} />)}</View>;
}

const styles = StyleSheet.create({
  flow: { gap: 7 },
  paragraph: { fontSize: 15, lineHeight: 24, minWidth: 0 },
  strong: { fontWeight: '600' },
  em: { fontStyle: 'italic' },
  inset: { paddingLeft: 10 },
  listRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 7 },
  listContent: { flex: 1, minWidth: 0, gap: 4 },
});
