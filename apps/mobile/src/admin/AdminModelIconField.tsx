import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { Image, ImagePlus, ImageUp, Search } from 'lucide-react-native';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Platform, Pressable, StyleSheet, Text, View, type LayoutRectangle } from 'react-native';
import { LOBEHUB_ICON_SLUGS } from '../../../web/shared/generated/lobehub-icons';
import { clearCacheFile } from '../chat/ui/cache-file';
import { appendMultipartFile } from '../pictures/native-multipart';
import { readData, type SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import { ResourceState, SettingNote, useSettingAction, useSettingsText, useSettingsToast } from '../settings/controls';
import { colorOpacity, SettingsButton, SettingsPopover, SettingsTextInput } from '../settings/settings-layout';
import { SettingsModelIcon } from '../settings/SettingsModelIcon';
import { useMobileTheme } from '../theme/mobile-theme';
import { responseRows } from './admin-resource-data';

const iconAssets = '/admin/llm/icon-assets';
const mimeTypes = ['image/png', 'image/jpeg', 'image/webp'];
const maxIconBytes = 1 << 20;
const columns = 6;
const builtInIcons = LOBEHUB_ICON_SLUGS.split(',')
  .filter((id) => !/-(?:brand|brand-color|color|text|text-cn)$/u.test(id))
  .map((id) => ({ id, name: id.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ') }));

export function AdminModelIconField({ session, value, vendor, maxLength, disabled, onChange, onUploadingChange }: {
  session: SessionHost; value: string; vendor: string; maxLength?: number; disabled?: boolean;
  onChange: (value: string) => void; onUploadingChange: (uploading: boolean) => void;
}) {
  const { colors, input, mutedSurface, focusRing, controlAccent } = useMobileTheme();
  const t = useSettingsText();
  const toast = useSettingsToast();
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const action = useSettingAction();
  const load = useCallback((signal: AbortSignal) =>
    settingRequest<unknown>(session, iconAssets + '?page=1&page_size=100', 'GET', undefined, signal), [session]);
  const assets = useSettingsResource(load, Boolean(anchor));
  const filter = query.trim().toLowerCase();
  const library = responseRows(assets.value).flatMap(({ publicID, ref }) =>
    typeof publicID === 'string' && typeof ref === 'string' && publicID.toLowerCase().includes(filter)
      ? [{ id: ref, name: t('已上传图标', 'Uploaded icon') + ' · ' + publicID }] : []);
  const matchedIcons = builtInIcons.filter(({ id, name }) => id.includes(filter) || name.toLowerCase().includes(filter));
  const iconHelp = t(
    '优先使用内置图标，同时支持上传 PNG、JPEG、WebP 等自定义图标，或使用 http(s) 图片 URL。',
    'Prefer built-in icons. You can also upload custom PNG, JPEG, or WebP icons, or use an http(s) image URL.',
  );
  const chooseLabel = t('选择或上传图标', 'Choose or upload an icon');
  const searchLabel = t('搜索图标', 'Search icons');
  const close = () => { if (!action.busy) setAnchor(undefined); };

  function upload() {
    void action.run(async () => {
      onUploadingChange(true);
      try {
        const picked = await getDocumentAsync({ type: mimeTypes, copyToCacheDirectory: true });
        if (picked.canceled) return;
        const file = picked.assets[0];
        const cached = Platform.OS === 'web' ? undefined : new File(file.uri);
        try {
          if (file.mimeType && !mimeTypes.includes(file.mimeType)) {
            throw new Error(t('仅支持 PNG、JPEG 或 WebP 图标', 'Only PNG, JPEG, or WebP icons are supported'));
          }
          const size = file.size ?? cached?.size;
          if (size !== undefined && (size <= 0 || size > maxIconBytes)) {
            throw new Error(t('图标文件不能超过 1 MiB', 'The icon file cannot exceed 1 MiB'));
          }
          const body = new FormData();
          appendMultipartFile(body, 'file', { uri: file.uri, name: file.name, mimeType: file.mimeType, size, file: file.file });
          const { ref, reused } = await session.request('/api/v1' + iconAssets, { method: 'POST', body })
            .then(readData<{ ref?: string; reused?: boolean }>);
          if (!ref) throw new Error(t('无法读取已上传的图标。', 'The uploaded icon is unavailable.'));
          onChange(ref);
          setAnchor(undefined);
          toast.show(reused ? t('已复用相同图标', 'Reused the existing icon') : t('图标已上传', 'Icon uploaded'));
        } finally {
          if (cached) clearCacheFile(cached);
        }
      } finally {
        onUploadingChange(false);
      }
    });
  }

  const rows = [
    ...(library.length ? iconRows(t('已上传', 'Uploaded'), library) : []),
    ...(matchedIcons.length ? iconRows(t('内置图标', 'Built-in icons'), matchedIcons.slice(0, 120)) : []),
  ];
  const disabledInput = disabled || action.busy;
  return <>
    <View style={[styles.control, {
      backgroundColor: colors.background, borderColor: focused ? colorOpacity(focusRing, .6) : colorOpacity(input, .4),
      opacity: disabledInput ? .5 : 1,
    }]}>
      <View style={[styles.preview, { backgroundColor: colorOpacity(mutedSurface, .7) }]}>
        <SettingsModelIcon origin={session.origin} icon={value} allowExternal
          fallback={<Image size={14} strokeWidth={1.5} color={colors.muted} />} />
      </View>
      <SettingsTextInput accessibilityLabel={t('图标', 'Icon')} accessibilityHint={iconHelp}
        value={value} onChangeText={onChange} editable={!disabledInput} placeholder="openai" maxLength={maxLength}
        autoCorrect={false} autoCapitalize="none" onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        style={styles.controlInput} />
      <View ref={trigger} collapsable={false}>
        <Pressable accessibilityRole="button" accessibilityLabel={chooseLabel} accessibilityState={{ disabled: disabledInput }}
          disabled={disabledInput} hitSlop={4} onPress={() => {
            setQuery('');
            trigger.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }));
          }} style={({ pressed }) => [styles.iconButton, { backgroundColor: pressed ? controlAccent : mutedSurface }]}>
          {action.busy ? <ActivityIndicator size={14} color={colors.muted} />
            : <ImagePlus size={14} strokeWidth={1.5} color={colors.muted} />}
        </Pressable>
      </View>
    </View>
    {!value.trim() && <SettingNote>{t(
      `未填写时将优先按模型名自动匹配模型 icon；当前归类为 ${vendor}。`,
      `When empty, the icon is inferred from the model name first. Current vendor category: ${vendor}.`,
    )}</SettingNote>}
    {anchor && <SettingsPopover anchor={anchor} minWidth={320} preferredHeight={394} align="end"
      onClose={close} style={styles.popover}>
      <View style={styles.tools}>
        <View style={styles.search}>
          <Search size={14} strokeWidth={1.5} color={colors.muted} style={styles.searchIcon} />
          <SettingsTextInput accessibilityLabel={searchLabel} placeholder={searchLabel}
            autoCapitalize="none" autoCorrect={false} value={query} onChangeText={setQuery} style={styles.searchInput} />
        </View>
        <SettingsButton label={t('上传', 'Upload')} icon={ImageUp} variant="secondary" disabled={action.busy} onPress={upload} />
      </View>
      {action.error && <SettingNote error>{action.error}</SettingNote>}
      {assets.value === undefined && <ResourceState
        error={assets.error ? t('已上传图标加载失败', 'Failed to load uploaded icons') : undefined} retry={assets.retry} />}
      <FlatList data={rows} keyExtractor={(item) => item.key} style={styles.results}
        initialNumToRender={6} maxToRenderPerBatch={6} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
        ListEmptyComponent={assets.value === undefined ? null
          : <Text style={[styles.empty, { color: colors.muted }]}>{t('没有匹配的图标', 'No matching icons')}</Text>}
        ListFooterComponent={matchedIcons.length > 120
          ? <Text style={[styles.help, { color: colors.muted }]}>{t('请输入关键词缩小范围', 'Enter a keyword to narrow the results')}</Text> : null}
        renderItem={({ item }) => 'title' in item
          ? <Text style={[styles.heading, { color: colors.muted }]}>{item.title}</Text>
          : <View style={styles.gridRow}>{item.icons.map(({ id, name }) => {
            const selected = value.trim().toLowerCase() === id.toLowerCase();
            return <View key={id} style={styles.cell}>
              <Pressable accessibilityRole="button" accessibilityLabel={id.startsWith('asset:') ? name : `${name} (${id})`}
                accessibilityState={{ selected, disabled: action.busy }} disabled={action.busy}
                onPress={() => { onChange(id); close(); }}
                style={({ pressed }) => [styles.tile, (pressed || selected) && { backgroundColor: mutedSurface }]}>
                <SettingsModelIcon origin={session.origin} icon={id} size={20} />
              </Pressable>
            </View>;
          })}</View>} />
      <Text style={[styles.help, { color: colors.muted, borderColor: colorOpacity(colors.border, .6) }]}>{iconHelp}</Text>
    </SettingsPopover>}
  </>;
}

type IconOption = { id: string; name: string };
type IconListRow = { key: string; title: string } | { key: string; icons: IconOption[] };

function iconRows(title: string, icons: IconOption[]): IconListRow[] {
  return [{ key: title, title }, ...Array.from({ length: Math.ceil(icons.length / columns) }, (_, index) => ({
    key: title + '-' + index, icons: icons.slice(index * columns, (index + 1) * columns),
  }))];
}

const styles = StyleSheet.create({
  control: { minHeight: 36, gap: 8, paddingHorizontal: 8, borderWidth: 1, borderRadius: 6, flexDirection: 'row', alignItems: 'center' },
  preview: { width: 24, height: 24, borderRadius: 4, justifyContent: 'center', alignItems: 'center' },
  controlInput: { width: 0, minWidth: 0, flex: 1, height: 34, paddingHorizontal: 0, borderWidth: 0, backgroundColor: 'transparent' },
  iconButton: { width: 24, height: 24, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  popover: { padding: 8, gap: 8 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  search: { flex: 1, minWidth: 0 },
  searchIcon: { position: 'absolute', top: 9, left: 10, zIndex: 1, pointerEvents: 'none' },
  searchInput: { paddingLeft: 32 },
  results: { flexGrow: 0, maxHeight: 288 },
  heading: { paddingHorizontal: 4, paddingVertical: 5, fontSize: 11, fontWeight: '500' },
  gridRow: { flexDirection: 'row' },
  cell: { width: '16.666%', padding: 2 },
  tile: { aspectRatio: 1, borderRadius: 6, justifyContent: 'center', alignItems: 'center' },
  empty: { padding: 16, textAlign: 'center', fontSize: 12 },
  help: { borderTopWidth: StyleSheet.hairlineWidth, padding: 4, paddingTop: 6, fontSize: 11, lineHeight: 15 },
});
