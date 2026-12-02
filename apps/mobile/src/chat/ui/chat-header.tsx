import { HatGlasses, PanelLeft, Share2, SquarePen, Volume2, VolumeX } from 'lucide-react-native';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, BackHandler, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { currentEditValue } from '../runtime/chat-api';
import type { ChatRuntime } from '../runtime/use-chat-runtime';
import { IconButton } from './controls';
import type { ChatTheme } from './theme';

type OpenMenu = (getAnchor: () => View | null) => void;
type TitleRename = {
  id: string;
  title: string;
  save: ChatRuntime['renameConversation'];
  refresh: ChatRuntime['refreshConversation'];
};
type TitleEdit = { expectedTitle: string; status: 'editing' | 'saving' | 'conflict' };

export function ChatHeader({ colors, title, rename, tablet, temporary, canToggleTemporary, readAloud, onSidebar, onNew, onConversationMenu, onShareMenu, onTemporary, onReadAloud }: {
  colors: ChatTheme; title: string; tablet: boolean; temporary: boolean;
  canToggleTemporary: boolean; readAloud: boolean;
  rename?: TitleRename;
  onSidebar: () => void; onNew: () => void; onConversationMenu?: OpenMenu; onShareMenu?: OpenMenu; onTemporary: () => void; onReadAloud: () => void;
}) {
  const shareAnchor = useRef<View>(null);
  const getShareAnchor = useCallback(() => shareAnchor.current, []);
  const edgeWidth = Math.max(80, (1 + Number(Boolean(onShareMenu)) + Number(canToggleTemporary)) * 40);
  return (
    <View style={[styles.bar, { borderBottomColor: colors.border, backgroundColor: colors.background }]}>
      <View style={[styles.edge, { width: edgeWidth }]}>
        {!tablet && <IconButton colors={colors} icon={PanelLeft} label="打开侧边栏" onPress={onSidebar} />}
        {!tablet && <IconButton colors={colors} icon={SquarePen} label="新对话" onPress={onNew} />}
      </View>
      <View style={styles.center}>
        <ConversationTitle key={rename?.id} colors={colors} title={title} rename={rename} onMenu={onConversationMenu} />
      </View>
      <View style={[styles.edge, styles.right, { width: edgeWidth }]}>
        <IconButton colors={colors} icon={readAloud ? Volume2 : VolumeX} label={readAloud ? '关闭自动朗读' : '开启自动朗读'}
          accessibilityState={{ selected: readAloud }} onPress={onReadAloud} />
        {onShareMenu && <View ref={shareAnchor} collapsable={false}><IconButton colors={colors} icon={Share2} label="分享 & 导出" onPress={() => onShareMenu(getShareAnchor)} /></View>}
        {canToggleTemporary && <IconButton colors={colors} icon={HatGlasses} label={temporary ? '正常对话' : '临时对话'}
          color={temporary ? colors.accent : undefined} accessibilityState={{ selected: temporary }} onPress={onTemporary} />}
      </View>
    </View>
  );
}

function ConversationTitle({ colors, title, rename, onMenu }: {
  colors: ChatTheme; title: string; rename?: TitleRename; onMenu?: OpenMenu;
}) {
  const anchor = useRef<View>(null);
  const input = useRef<TextInput>(null);
  const titleWidth = useRef(0);
  const edit = useRef<TitleEdit | undefined>(undefined);
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const editing = draft !== undefined;
  const close = useCallback(() => {
    edit.current = undefined;
    input.current?.blur();
    setDraft(undefined);
    setBusy(false);
  }, []);
  const cancel = useCallback(() => {
    if (edit.current?.status === 'editing') close();
  }, [close]);

  useLayoutEffect(() => () => { edit.current = undefined; }, []);
  useEffect(() => {
    if (!editing) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { cancel(); return true; });
    const keyboard = Keyboard.addListener('keyboardDidHide', cancel);
    return () => { back.remove(); keyboard.remove(); };
  }, [cancel, editing]);

  async function save(value: string, target: TitleEdit, expectedTitle: string) {
    if (!rename || edit.current !== target) return;
    target.status = 'saving';
    setBusy(true);
    try {
      const updated = await rename.save(rename.id, value, expectedTitle);
      if (edit.current !== target) return;
      if (updated) close();
      else { target.status = 'editing'; setBusy(false); }
    } catch (error) {
      if (edit.current !== target) return;
      const current = currentEditValue(error, 'title');
      if (current === undefined) {
        target.status = 'editing';
        setBusy(false);
        return;
      }
      target.status = 'conflict';
      Alert.alert('会话标题已更新', current ? `当前标题：${current}\n你的草稿已保留。` : '当前标题已清空。你的草稿已保留。', [
        { text: '保留当前标题', style: 'cancel', onPress: () => {
          if (edit.current !== target) return;
          close();
          void rename.refresh(rename.id);
        } },
        { text: '保存我的标题', onPress: () => void save(value, target, current) },
      ], { cancelable: false });
    }
  }

  if (editing) return <TextInput ref={input} autoFocus selectTextOnFocus underlineColorAndroid="transparent" value={draft} onChangeText={setDraft} onBlur={cancel}
    accessibilityLabel="会话标题" accessibilityState={{ busy }} editable={!busy} maxLength={240}
    returnKeyType="done" submitBehavior="submit" onSubmitEditing={({ nativeEvent }) => {
      const target = edit.current;
      if (!target || target.status !== 'editing') return;
      const value = nativeEvent.text.trim();
      if (!value || value === target.expectedTitle) close();
      else void save(value, target, target.expectedTitle);
    }}
    style={[styles.title, styles.titleInput, { color: colors.foreground, borderColor: colors.border, width: Math.max(56, titleWidth.current + 14) }]} />;

  const label = <Text numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>{title}</Text>;
  if (!rename) return <View accessibilityRole="header" style={styles.titleButton}>{label}</View>;
  const openMenu = onMenu ? () => onMenu(() => anchor.current) : undefined;
  return <Pressable ref={anchor} collapsable={false} accessibilityRole="button" accessibilityHint={onMenu ? '轻点编辑标题，长按打开会话菜单' : '编辑会话标题'}
    onLayout={({ nativeEvent }) => { titleWidth.current = nativeEvent.layout.width; }}
    onPress={() => {
      edit.current = { expectedTitle: rename.title, status: 'editing' };
      setDraft(rename.title);
    }} onLongPress={openMenu} hitSlop={6} style={styles.titleButton}>
    {label}
  </Pressable>;
}

const styles = StyleSheet.create({
  bar: { minHeight: 49, paddingHorizontal: 3, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  edge: { flexDirection: 'row', alignItems: 'center' },
  right: { justifyContent: 'flex-end' },
  center: { flex: 1, flexShrink: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
  titleButton: { maxWidth: '100%', minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  titleInput: { maxWidth: '100%', minHeight: 32, borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 0 },
});
