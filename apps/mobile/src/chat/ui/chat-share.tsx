import type { ConversationResponse, ConversationShareResponse } from '@deeix/api-contract';
import * as Clipboard from 'expo-clipboard';
import { Copy, RefreshCw, Share2, Trash2 } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Share, StyleSheet, Text, View } from 'react-native';
import type { MobileSession } from '../../session/types';
import { requestData } from './chat-web-api';
import { MenuRow, Panel, TextButton } from './controls';
import type { ChatTheme } from './theme';

export function ChatShare({ conversation, request, origin, defaultMessageIDs, colors, onClose, onShareChange }: {
  conversation: Pick<ConversationResponse, 'publicID' | 'title'>; request: MobileSession['request']; origin: string; defaultMessageIDs?: string[];
  colors: ChatTheme; onClose: () => void; onShareChange?: (share: ConversationShareResponse) => void;
}) {
  const [share, setShare] = useState<ConversationShareResponse>();
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const operation = useRef<AbortController | undefined>(undefined);
  const path = `/api/v1/conversations/${encodeURIComponent(conversation.publicID)}/share`;
  const currentURL = share?.status === 'active' && share.shareID ? new URL(`/share?conversation_id=${encodeURIComponent(share.shareID)}`, origin).href : '';
  const hasBranch = defaultMessageIDs === undefined || defaultMessageIDs.length > 0;
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void requestData<ConversationShareResponse>(request, path, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setShare(data);
    }, (reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '无法加载分享链接');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); operation.current?.abort(); };
  }, [attempt, path, request]);

  const apply = async (action: 'create' | 'regenerate' | 'revoke') => {
    if (operation.current || (action !== 'revoke' && !hasBranch)) return;
    const controller = new AbortController();
    operation.current = controller;
    setWorking(true);
    setCopied(false);
    setError('');
    try {
      const result = await requestData<ConversationShareResponse>(request, action === 'regenerate' ? `${path}/regenerate` : path, {
        method: action === 'revoke' ? 'DELETE' : 'POST', signal: controller.signal,
        ...(action === 'revoke' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultMessagePublicIDs: defaultMessageIDs }) }),
      });
      if (!controller.signal.aborted) {
        setShare(result);
        onShareChange?.(result);
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '分享操作失败');
    } finally {
      if (operation.current === controller) operation.current = undefined;
      if (!controller.signal.aborted) setWorking(false);
    }
  };

  return <Panel title="分享对话" colors={colors} onClose={() => { if (!operation.current) onClose(); }}>
    <Text style={[styles.title, { color: colors.foreground }]}>{conversation.title || '新对话'}</Text>
    {loading || working ? <ActivityIndicator style={styles.loading} color={colors.muted} /> : null}
    {error && <View><Text accessibilityRole="alert" style={[styles.error, { color: colors.danger }]}>{error}</Text><TextButton label="重试加载" colors={colors} onPress={() => setAttempt((n) => n + 1)} /></View>}
    {currentURL ? <>
      <Text selectable style={[styles.url, { color: colors.accent, backgroundColor: colors.background }]}>{currentURL}</Text>
      <MenuRow icon={Copy} label={copied ? '已复制' : '复制链接'} colors={colors} disabled={working} onPress={() => void Clipboard.setStringAsync(currentURL).then(setCopied, () => undefined)} />
      <MenuRow icon={Share2} label="分享链接" colors={colors} disabled={working} onPress={() => void Share.share({ message: currentURL, url: currentURL, title: conversation.title }).catch(() => undefined)} />
      <MenuRow icon={RefreshCw} label="重新生成链接" colors={colors} disabled={working || !hasBranch} onPress={() => void apply('regenerate')} />
      <MenuRow icon={Trash2} label="关闭分享" colors={colors} danger disabled={working} onPress={() => Alert.alert('关闭分享', '关闭后，已有链接将失效。', [{ text: '取消', style: 'cancel' }, { text: '关闭分享', style: 'destructive', onPress: () => void apply('revoke') }])} />
    </> : (!loading && (!error || share) && (hasBranch
      ? <TextButton label="创建公开链接" primary colors={colors} disabled={working} onPress={() => void apply('create')} />
      : <Text style={[styles.title, { color: colors.muted }]}>此对话暂无可分享的消息。</Text>))}
  </Panel>;
}

const styles = StyleSheet.create({ title: { fontSize: 14, margin: 8 }, url: { padding: 9, borderRadius: 8, fontSize: 13, marginHorizontal: 8 }, loading: { paddingVertical: 12 }, error: { margin: 8, fontSize: 13 } });
