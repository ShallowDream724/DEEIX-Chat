import { X } from 'lucide-react-native';
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { ChatTheme } from '../theme/mobile-theme';
import { ReviewButton, ReviewPager } from './camera-review-controls';
import type { CameraPage } from './use-camera-vision';

export function CameraPhotoReview({ page, index, count, colors, draft, onDraft, onPage, onClose, onRetake, onSubmit }: {
  page: CameraPage;
  index: number;
  count: number;
  colors: ChatTheme;
  draft: string;
  onDraft: (value: string) => void;
  onPage: (page: number) => void;
  onClose: () => void;
  onRetake: () => void;
  onSubmit: (prompt?: string) => void;
}) {
  const suggestions = draft.trim() ? [] : page.suggestions ?? [];
  return <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <View style={styles.header}>
      <ReviewButton label="关闭" icon={<X size={21} color={colors.foreground} />} colors={colors} onPress={onClose} />
      <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>照片预览</Text>
      <ReviewButton label="重选" colors={colors} onPress={onRetake} />
    </View>
    <View style={[styles.stage, { backgroundColor: colors.bubble }]}>
      <Image accessibilityLabel="已选照片" source={{ uri: page.preview?.uri ?? page.attachment.uri }} style={StyleSheet.absoluteFill}
        resizeMethod="resize" resizeMode="contain" />
    </View>
    <ReviewPager count={count} index={index} onPage={onPage} colors={colors} />
    <SafeAreaView edges={['bottom']} style={[styles.footer, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <TextInput value={draft} onChangeText={onDraft} multiline placeholder="添加图片说明或问题" placeholderTextColor={colors.muted}
        accessibilityLabel="添加图片说明或问题" underlineColorAndroid="transparent" style={[styles.input, { color: colors.foreground }]} />
      {suggestions.length ? <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} style={styles.suggestions}
        contentContainerStyle={styles.pills}>
        {suggestions.map(({ label, prompt }) => <Pressable accessibilityRole="button" accessibilityLabel={label} key={prompt}
          onPress={() => onDraft(prompt)} style={({ pressed }) => [styles.pill, { backgroundColor: pressed ? colors.accentSurface : colors.bubble, borderColor: colors.border }]}>
          <Text numberOfLines={1} style={[styles.pillLabel, { color: colors.foreground }]}>{label}</Text>
        </Pressable>)}
      </ScrollView> : null}
      <View style={styles.actions}>
        <ReviewButton label={draft.trim() ? '带入对话' : count > 1 ? `使用 ${count} 个文件` : '使用照片'} kind="primary" colors={colors}
          onPress={() => onSubmit(draft.trim() || undefined)} />
      </View>
    </SafeAreaView>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  header: { minHeight: 52, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 10 },
  title: { fontSize: 16, fontWeight: '600' },
  stage: { flex: 1, minHeight: 0 },
  footer: { paddingHorizontal: 14, paddingVertical: 9, gap: 5, borderTopWidth: StyleSheet.hairlineWidth },
  input: { minHeight: 44, maxHeight: 94, fontSize: 15, paddingVertical: 8, paddingHorizontal: 4 },
  suggestions: { flexGrow: 0 },
  pills: { gap: 6, alignItems: 'center', paddingVertical: 2 },
  pill: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, paddingHorizontal: 11, minHeight: 33, maxWidth: 230, justifyContent: 'center' },
  pillLabel: { fontSize: 13, fontWeight: '500' },
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
});
