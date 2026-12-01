import { Ghost, PanelLeft, Share2, SquarePen, Volume2, VolumeX } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { IconButton } from './controls';
import type { ChatTheme } from './theme';

export function ChatHeader({ colors, title, tablet, temporary, canRename, canShare, canToggleTemporary, readAloud, onSidebar, onNew, onRename, onShare, onTemporary, onReadAloud }: {
  colors: ChatTheme; title: string; tablet: boolean; temporary: boolean;
  canRename: boolean; canShare: boolean; canToggleTemporary: boolean; readAloud: boolean;
  onSidebar: () => void; onNew: () => void; onRename: (name: string) => void; onShare: () => void; onTemporary: () => void; onReadAloud: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = () => {
    const next = draft?.trim();
    if (next && next !== title) onRename(next);
    setDraft(null);
  };
  return (
    <View style={[styles.bar, { borderBottomColor: colors.border, backgroundColor: colors.background }]}>
      <View style={styles.edge}>
        {!tablet && <IconButton colors={colors} icon={PanelLeft} label="打开侧边栏" onPress={onSidebar} />}
        {!tablet && <IconButton colors={colors} icon={SquarePen} label="新对话" onPress={onNew} />}
      </View>
      <View style={styles.center}>
        {draft !== null ? (
          <View style={styles.editor}>
            <Text accessible={false} numberOfLines={1} style={[styles.title, styles.measure, { color: colors.foreground }]}>{draft || '\u2002'}</Text>
            <TextInput autoFocus selectTextOnFocus accessibilityLabel="重命名对话" value={draft} maxLength={240}
              returnKeyType="done" onChangeText={setDraft} onBlur={() => setDraft(null)} onSubmitEditing={finish}
              selectionColor={colors.accentSurface} style={[styles.title, styles.input, { color: colors.foreground }]} />
          </View>
        ) : (
          <Pressable disabled={!canRename} accessibilityRole={canRename ? 'button' : 'header'}
            accessibilityHint={canRename ? '重命名对话' : undefined} onPress={() => setDraft(title)} hitSlop={6} style={styles.titleButton}>
            <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>{title}</Text>
          </Pressable>
        )}
      </View>
      <View style={[styles.edge, styles.right]}>
        <IconButton colors={colors} icon={readAloud ? Volume2 : VolumeX} label={readAloud ? '关闭自动朗读' : '开启自动朗读'}
          accessibilityState={{ selected: readAloud }} onPress={onReadAloud} />
        {canShare && <IconButton colors={colors} icon={Share2} label="分享对话" onPress={onShare} />}
        {canToggleTemporary && <IconButton colors={colors} icon={Ghost} label={temporary ? '退出临时对话' : '临时对话'}
          color={temporary ? colors.accent : undefined} accessibilityState={{ selected: temporary }} onPress={onTemporary} />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { minHeight: 49, paddingHorizontal: 3, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  edge: { width: 80, flexDirection: 'row', alignItems: 'center' },
  right: { justifyContent: 'flex-end' },
  center: { flex: 1, flexShrink: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'center', maxWidth: '100%' },
  titleButton: { maxWidth: '100%', minHeight: 36, justifyContent: 'center' },
  editor: { maxWidth: '100%', minHeight: 36, justifyContent: 'center' },
  measure: { minWidth: 32, opacity: 0, paddingHorizontal: 2 },
  input: { position: 'absolute', left: 0, right: 0, paddingVertical: 0, paddingHorizontal: 2, minHeight: 36 },
});
