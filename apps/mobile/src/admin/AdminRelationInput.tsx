import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, ChevronRight } from 'lucide-react-native';
import type { SessionHost } from '../session/host';
import { useSettingsResource } from '../settings/api';
import {
  ResourceState, SettingActions, SettingButton, SettingDialog, SettingInput, SettingItem, SettingNote, useSettingsText,
} from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { adminRequest } from './admin-request';
import { type DraftValue, isRow, responseRows, withQuery } from './admin-resource-data';
import type { AdminRow, Relation } from './admin-types';

export function RelationInput({ session, label, relation, draft, value, disabled, required, multiple, numeric, onChange }: {
  session: SessionHost; label: string; relation: Relation; draft: AdminRow; value: DraftValue;
  disabled?: boolean; required?: boolean; multiple?: boolean; numeric?: boolean; onChange: (value: DraftValue, selectedTitle?: string) => void;
}) {
  const t = useSettingsText();
  const [open, setOpen] = useState(false);
  const [selectedLabel, setSelectedLabel] = useState<{ value: string; label: string }>();
  const path = typeof relation.path === 'function' ? relation.path(draft) : relation.path;
  const selected = Array.isArray(value) ? value.map(String) : value ? [String(value)] : [];
  const description = multiple ? t(`已选 ${selected.length} 项`, `${selected.length} selected`)
    : selectedLabel?.value === selected[0] ? selectedLabel?.label : selected[0];
  return <>
    <SettingItem title={label} detail={description}>
      <SettingButton label={t('选择', 'Select')} disabled={disabled || !path} onPress={() => setOpen(true)} />
    </SettingItem>
    {open && path && <RelationDialog
      {...{ session, relation, path, label, selected, multiple, required }}
      onClose={() => setOpen(false)}
      onSelect={(keys, title) => {
        if (title) setSelectedLabel({ value: keys[0], label: title });
        onChange(multiple ? keys.map((key) => numeric ? Number(key) : key) : keys[0] ?? '', title);
        if (!multiple) setOpen(false);
      }} />}
  </>;
}

function RelationDialog({ session, relation, path, label, selected, multiple, required, onClose, onSelect }: {
  session: SessionHost; relation: Relation; path: string; label: string; selected: string[];
  multiple?: boolean; required?: boolean; onClose: () => void; onSelect: (keys: string[], title?: string) => void;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const [page, setPage] = useState(1);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const pageSize = 30;
  const requestPath = withQuery(path, {
    ...(relation.paged ? { page: String(page), page_size: String(pageSize) } : {}),
    ...(relation.search ? { [relation.search]: query } : {}),
  });
  const load = useCallback((signal: AbortSignal) => adminRequest(session, requestPath, 'GET', undefined, signal), [session, requestPath]);
  const loaded = useSettingsResource(load);
  const record = isRow(loaded.value) ? loaded.value : {};
  const rows = responseRows(loaded.value);
  const filtered = relation.search || !draft.trim() ? rows : rows.filter((row) =>
    `${row[relation.title]} ${relation.hint ? row[relation.hint] : ''}`.toLowerCase().includes(draft.trim().toLowerCase()));
  const applySearch = () => { setPage(1); setQuery(draft); };
  return <SettingDialog title={label} onClose={onClose}>
    <SettingInput label={t('搜索', 'Search')} value={draft} onChangeText={setDraft} returnKeyType="search" onSubmitEditing={applySearch} />
    <SettingActions>
      {relation.search && <SettingButton label={t('搜索', 'Search')} onPress={applySearch} />}
      {!required && <SettingButton label={t('清除选择', 'Clear selection')} onPress={() => onSelect([])} />}
    </SettingActions>
    {loaded.value === undefined ? <ResourceState error={loaded.error} retry={loaded.retry} /> : <>
      {!filtered.length && <SettingNote>{t('没有匹配的选项。', 'No matching options.')}</SettingNote>}
      {filtered.map((row) => {
        const id = row[relation.key];
        if (typeof id !== 'number' && typeof id !== 'string') return null;
        const key = String(id);
        const title = String(row[relation.title] || key);
        const chosen = selected.includes(key);
        return <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: chosen }}
          style={[styles.option, { borderColor: colors.border }]} onPress={() => onSelect(
            multiple ? chosen ? selected.filter((item) => item !== key) : [...selected, key] : [key], multiple ? undefined : title,
          )}>
          <View style={styles.optionText}>
            <Text style={{ color: colors.foreground, fontSize: 14 }}>{title}</Text>
            {!!(relation.hint && row[relation.hint]) && <SettingNote>{String(row[relation.hint])}</SettingNote>}
          </View>
          {chosen ? <Check size={17} color={colors.accent} /> : !multiple && <ChevronRight size={16} color={colors.subtle} />}
        </Pressable>;
      })}
      {relation.paged && (page > 1 || Number(record.total ?? 0) > page * pageSize) && <SettingActions>
        <SettingButton label={t('上一页', 'Previous page')} disabled={page <= 1} onPress={() => setPage(page - 1)} />
        <SettingButton label={t('下一页', 'Next page')} disabled={Number(record.total ?? 0) <= page * pageSize} onPress={() => setPage(page + 1)} />
      </SettingActions>}
    </>}
    {multiple && <SettingActions>
      <SettingButton label={t(`完成 · 已选 ${selected.length}`, `Done · ${selected.length} selected`)} primary onPress={onClose} />
    </SettingActions>}
  </SettingDialog>;
}

const styles = StyleSheet.create({
  option: { paddingVertical: 8, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  optionText: { flex: 1, minWidth: 0, gap: 3 },
});
