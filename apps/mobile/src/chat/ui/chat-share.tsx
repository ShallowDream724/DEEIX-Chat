import type { ConversationResponse, ConversationShareResponse } from '@deeix/api-contract';
import * as Clipboard from 'expo-clipboard';
import { Copy, ExternalLink, RefreshCw, Share2, Trash2 } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Share, StyleSheet, Text, View } from 'react-native';
import type { MobileSession } from '../../session/types';
import { requestData } from './chat-web-api';
import { MenuRow, TextButton } from './controls';
import type { ChatTheme } from './theme';

export function ChatShare({ conversation, request, origin, defaultBranchIDs, colors, onShareChange, onBusyChange, onClose }: {
  conversation: Pick<ConversationResponse, 'publicID' | 'title' | 'messageCount'>; request: MobileSession['request']; origin: string; defaultBranchIDs?: string[];
  colors: ChatTheme; onShareChange?: (share: ConversationShareResponse) => void; onBusyChange: (working: boolean) => void; onClose: () => void;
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
  const hasMessages = conversation.messageCount > 0;
  const snapshotTitle = (currentURL ? share?.titleSnapshot?.trim() : undefined) || conversation.title.trim() || '新对话';
  const snapshotCount = currentURL ? share?.messageCount : undefined;
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void requestData<ConversationShareResponse>(request, path, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setShare(data);
    }, (reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '无法加载分享链接');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => {
      controller.abort();
      if (operation.current) {
        operation.current.abort();
        operation.current = undefined;
        onBusyChange(false);
      }
    };
  }, [attempt, onBusyChange, path, request]);

  const perform = async (work: (signal: AbortSignal) => Promise<void>, fallback: string) => {
    if (operation.current || loading) return false;
    const controller = new AbortController();
    operation.current = controller;
    setWorking(true);
    onBusyChange(true);
    setCopied(false);
    setError('');
    try {
      await work(controller.signal);
      return !controller.signal.aborted;
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : fallback);
      return false;
    } finally {
      if (operation.current === controller) operation.current = undefined;
      if (!controller.signal.aborted) { setWorking(false); onBusyChange(false); }
    }
  };

  const apply = (action: 'create' | 'regenerate' | 'revoke') => {
    if (action !== 'revoke' && !hasMessages) return;
    void perform(async (signal) => {
      const result = await requestData<ConversationShareResponse>(request, action === 'regenerate' ? `${path}/regenerate` : path, {
        method: action === 'revoke' ? 'DELETE' : 'POST', signal,
        ...(action === 'revoke' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultMessagePublicIDs: defaultBranchIDs }) }),
      });
      if (!signal.aborted) {
        setShare(result);
        onShareChange?.(result);
      }
    }, '分享操作失败');
  };

  const copyLink = async (closeAfterCopy = false) => {
    const success = await perform(async () => {
      if (!currentURL || !await Clipboard.setStringAsync(currentURL).catch(() => false)) throw new Error('无法复制分享链接');
    }, '无法复制分享链接');
    if (!success) return;
    if (closeAfterCopy) onClose();
    else setCopied(true);
  };

  return <>
    <Text numberOfLines={2} style={[styles.title, { color: colors.foreground }]}>{snapshotTitle}{snapshotCount ? ` · ${snapshotCount} 条快照消息` : ''}</Text>
    <Text style={[styles.description, { color: colors.muted }]}>获得公开链接的人可以查看整个对话的快照，包括各个分支。</Text>
    {loading || working ? <ActivityIndicator style={styles.loading} color={colors.muted} /> : null}
    {error && <View><Text accessibilityRole="alert" style={[styles.error, { color: colors.danger }]}>{error}</Text>
      {!share && <TextButton label="重试加载" colors={colors} onPress={() => setAttempt((n) => n + 1)} />}</View>}
    {currentURL ? <>
      <Text style={[styles.description, { color: colors.muted }]}>公开链接</Text>
      <Text selectable style={[styles.url, { color: colors.accent, backgroundColor: colors.background }]}>{currentURL}</Text>
      <MenuRow icon={Copy} label={copied ? '链接已复制' : '复制分享链接'} colors={colors} disabled={working || loading} onPress={() => void copyLink()} />
      <MenuRow icon={ExternalLink} label="打开分享链接" colors={colors} disabled={working || loading} onPress={() => void Linking.openURL(currentURL).catch(() => setError('无法打开分享链接'))} />
      <MenuRow icon={Share2} label="分享链接" colors={colors} disabled={working || loading} onPress={() => void Share.share({ message: currentURL, url: currentURL, title: snapshotTitle }).catch(() => setError('无法分享链接'))} />
      <MenuRow icon={RefreshCw} label="重新生成链接" colors={colors} disabled={working || loading || !hasMessages} onPress={() => apply('regenerate')} />
      <MenuRow icon={Trash2} label="取消分享" colors={colors} danger disabled={working || loading} onPress={() => Alert.alert('取消分享', '取消后，已有链接将失效。', [{ text: '返回', style: 'cancel' }, { text: '取消分享', style: 'destructive', onPress: () => apply('revoke') }])} />
      <View style={styles.footer}><TextButton label="复制并关闭" primary colors={colors} disabled={working || loading} onPress={() => void copyLink(true)} /></View>
    </> : (!loading && (!error || share) && (hasMessages
      ? <TextButton label="创建公开链接" primary colors={colors} disabled={working} onPress={() => apply('create')} />
      : <Text style={[styles.title, { color: colors.muted }]}>此对话暂无可分享的消息。</Text>))}
  </>;
}

const styles = StyleSheet.create({
  title: { fontSize: 14, fontWeight: '500', marginHorizontal: 8, marginTop: 6 },
  description: { fontSize: 12, lineHeight: 17, marginHorizontal: 8, marginVertical: 5 },
  url: { padding: 9, borderRadius: 8, fontSize: 13, marginHorizontal: 8, marginBottom: 5 },
  loading: { paddingVertical: 12 }, error: { margin: 8, fontSize: 13 },
  footer: { alignItems: 'flex-end', paddingHorizontal: 8, paddingTop: 4 },
});
