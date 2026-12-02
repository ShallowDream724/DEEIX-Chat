import type { AdminSection } from '@deeix/core';
import { randomUUID } from 'expo-crypto';
import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Check, ChevronRight, Square } from 'lucide-react-native';
import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { cacheResponse, clearCacheFile } from '../chat/ui/cache-file';
import { appendMultipartFile } from '../pictures/native-multipart';
import type { SessionHost } from '../session/host';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { useSettingsResource } from '../settings/api';
import {
  ActionState, confirmSetting, ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup,
  SettingInput, SettingItem, SettingNote, SettingPicker, SettingsLocale, useSettingAction, useSettingsText,
} from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminConfigSection, hasAdminConfig } from './AdminConfigSection';
import { AdminBatchOperations } from './AdminBatchOperations';
import { AdminReleaseCheck } from './AdminReleaseCheck';
import { AdminPricingActions, OfficialPricingEditor } from './AdminPricingActions';
import { AdminNativeToolPricing } from './AdminNativeToolPricing';
import { AdminResourceForm, RelationInput, adminRequest } from './AdminResourceForm';
import { AdminStatisticsChart } from './AdminStatisticsChart';
import { asRows, calendarRange, canShowField, choiceLabel, fieldLabel, isRow, normalizeDay, resolvePath, responseRows, validCalendarRange, withQuery } from './admin-resource-data';
import { adminResources } from './admin-resources';
import type { AdminRow, FormSpec, LocalLabel, Operation, Resource } from './admin-types';

const configLabel: LocalLabel = ['配置', 'Settings'];
const emptyRow: AdminRow = {};

export function NativeAdminSection({ session, section }: { session: SessionHost; section: AdminSection }) {
  const capabilities = useMobileCapabilities(session);
  return <SettingsLocale.Provider value={session.user.locale === 'en-US'}>
    <SectionBody key={section} session={session} section={section} billingGating={capabilities.billingGating}
      contentModeration={capabilities.contentModeration} />
  </SettingsLocale.Provider>;
}

function SectionBody({ session, section, billingGating, contentModeration }: {
  session: SessionHost; section: AdminSection; billingGating: boolean; contentModeration: boolean;
}) {
  const resources = (adminResources[section] ?? []).filter((resource) => (
    (billingGating || !/\/(?:plans|redemptions|redemption-codes|payment-orders)$/.test(resource.path)) &&
    (contentModeration || !resource.path.startsWith('/admin/content-moderation/'))
  ));
  const config = hasAdminConfig(section);
  const tabs = [...resources.map((resource) => resource.label), ...(config ? [configLabel] : [])];
  const [tab, setTab] = useState(0);
  const selected = Math.min(tab, tabs.length - 1);
  const resource = resources[selected];
  return <View style={styles.section}>
    {tabs.length > 1 && <ResourceTabs labels={tabs} selected={selected} onSelect={setTab} />}
    {resource ? <ResourcePane key={resource.label[1]} session={session} resource={resource} />
      : config ? <AdminConfigSection section={section} session={session} /> : null}
  </View>;
}

function ResourceTabs({ labels, selected, onSelect }: {
  labels: readonly LocalLabel[]; selected: number; onSelect: (index: number) => void;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
    contentContainerStyle={[styles.tabs, { borderBottomColor: colors.border }]}>
    {labels.map(([zh, en], index) => {
      const active = index === selected;
      return <Pressable key={en} accessibilityRole="tab" accessibilityState={{ selected: active }}
        style={[styles.tab, { borderColor: active ? colors.accent : 'transparent' }]} onPress={() => onSelect(index)}>
        <Text style={{ color: active ? colors.foreground : colors.subtle, fontSize: 14, fontWeight: active ? '600' : '400' }}>{t(zh, en)}</Text>
      </Pressable>;
    })}
  </ScrollView>;
}

type Editor = { form: FormSpec; row: AdminRow; title: string; path: string; prefill?: string; existing: boolean; confirm?: boolean };
type Result = { title: string; data: unknown; fields?: readonly string[]; moderationEventID?: string };
const pageSize = 30;

function ResourcePane({ session, resource, parent }: { session: SessionHost; resource: Resource; parent?: string }) {
  const t = useSettingsText();
  const flags = useMobileCapabilities(session);
  const [params, setParams] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState(false);
  const [selected, setSelected] = useState<AdminRow>();
  const [child, setChild] = useState<Resource>();
  const [editor, setEditor] = useState<Editor>();
  const [result, setResult] = useState<Result>();
  const [ordering, setOrdering] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<Map<string, AdminRow>>(() => new Map());
  const [batchOpen, setBatchOpen] = useState(false);
  const action = useSettingAction();
  const idField = resource.key ?? 'id';
  const canChangeRow = (row: AdminRow) => resource.canChange?.(row, session.user.role) ?? true;
  const canChange = !selected || canChangeRow(selected);
  const label = t(...resource.label);
  const base = resolvePath(resource.path, emptyRow, parent);
  const query = Object.fromEntries(Object.entries(params).filter(([key]) => !resource.localPage || key !== resource.search).map(([key, value]) => [
    key, /^(?:created_from|created_to|from|to)$/.test(key) ? normalizeDay(value.trim(), key.endsWith('to')) : value,
  ]));
  const path = base ? withQuery(base, {
    ...resource.defaults, ...resource.query?.(), ...query,
    ...(resource.paged ? { page: String(page), page_size: String(resource.size ?? pageSize) } : {}),
  }) : undefined;
  const load = useCallback((signal: AbortSignal) => path
    ? adminRequest(session, path, 'GET', undefined, signal) : Promise.resolve(undefined), [path, session]);
  const data = useSettingsResource(load, Boolean(path) && !resource.toolbarOnly);
  const root = isRow(data.value) ? data.value : emptyRow;
  const rows = resource.singleton ? [] : responseRows(data.value, resource.collection);
  const limit = resource.size ?? pageSize;
  const localSearch = resource.localPage && resource.search ? params[resource.search]?.trim().toLowerCase() : undefined;
  const filteredRows = !localSearch ? rows : rows.filter((row) => [resource.title ?? 'name', ...(resource.summary ?? [])]
    .some((key) => String(row[key] ?? '').toLowerCase().includes(localSearch)));
  const visibleRows = resource.localPage ? filteredRows.slice((page - 1) * limit, page * limit) : filteredRows;
  const selectable = visibleRows.filter((row) => Boolean(row[idField]) && canChangeRow(row));
  const total = resource.localPage ? filteredRows.length : Number(root.total ?? 0);
  const item = resource.singleton && isRow(root[resource.collection ?? '']) ? root[resource.collection!] as AdminRow : root;
  const titleFor = (row: AdminRow) => {
    const primary = row[resource.title ?? 'name'] || row.name || row.title || row.platformModelName || row[idField];
    return String(primary || label);
  };
  const display = (value: unknown) => {
    if (typeof value === 'boolean') return value ? t('是', 'Yes') : t('否', 'No');
    if (typeof value === 'string') return t(...choiceLabel(value));
    if (value == null) return '';
    return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
  };

  function openEditor(form: FormSpec, row: AdminRow, title: string, existing: boolean, confirm?: boolean) {
    const next = resolvePath(form.path, row, parent, idField);
    if (!next) return;
    setSelected(undefined);
    setEditor({ form, row, title, path: next, prefill: form.prefill ? resolvePath(form.prefill, row, parent, idField) : undefined,
      existing, confirm });
  }

  function perform(operation: Operation, row: AdminRow) {
    const title = t(...operation.label);
    if (operation.form) {
      openEditor(operation.form, row, title, operation.form.method !== 'POST', operation.confirm);
      return;
    }
    const target = operation.path && resolvePath(operation.path, row, parent, idField);
    if (!target) return;
    const onRun = () => void action.run(async () => {
      const url = withQuery(target, operation.query?.(row) ?? {});
      if (operation.download) {
        await download(session, url, row, title, t('设备当前无法分享文件。', 'Sharing is unavailable on this device.'));
        return;
      }
      const payload = await adminRequest(session, url, operation.method, operation.body?.(row));
      if (operation.result) {
        setSelected(undefined);
        setResult({ title, data: payload, fields: operation.result,
          moderationEventID: operation.result.includes('decryptedText') ? String(row[idField]) : undefined });
      }
      if (operation.method !== 'GET' || !operation.result) {
        setSelected(undefined);
        data.retry();
      }
    }, operation.method === 'GET' ? undefined : t('操作已完成。', 'Action completed.'));
    if (operation.confirm) {
      confirmSetting(title, row === root ? t('确认执行此操作？', 'Run this action?') : titleFor(row), {
        cancel: t('取消', 'Cancel'), confirm: t('确认', 'Confirm'),
      }, onRun);
    } else onRun();
  }

  function remove(row: AdminRow) {
    if (!resource.remove) return;
    const title = t('删除', 'Delete');
    perform({ label: [title, title], method: 'DELETE', path: resource.remove, confirm: true }, row);
  }

  function uploadFile() {
    const target = resource.upload && resolvePath(resource.upload, emptyRow, parent, idField);
    if (!target) return;
    void action.run(async () => {
      const pick = await getDocumentAsync({ type: resource.uploadAccept ?? '*/*', multiple: true, copyToCacheDirectory: true });
      if (pick.canceled) return;
      const failures: string[] = [];
      try {
        for (const file of pick.assets) {
          const body = new FormData();
          appendMultipartFile(body, 'file', { uri: file.uri, name: file.name, mimeType: file.mimeType, size: file.size });
          try { await adminRequest(session, target, 'POST', body); }
          catch (error) { failures.push(`${file.name} · ${error instanceof Error ? error.message : String(error)}`); }
        }
        data.retry();
        if (failures.length) throw new Error(failures.join('\n'));
      } finally { for (const file of pick.assets) clearCacheFile(new File(file.uri)); }
    });
  }

  function submitSearch() {
    if (!resource.search) return;
    const field = resource.search;
    setPage(1);
    setParams((previous) => ({ ...previous, [field]: search.trim() }));
  }

  function toggleSelected(row: AdminRow) {
    const key = String(row[idField]);
    setSelection((previous) => {
      const next = new Map(previous);
      if (next.has(key)) next.delete(key);
      else next.set(key, row);
      return next;
    });
  }

  function selectPage() {
    setSelection((previous) => {
      const next = new Map(previous);
      const allSelected = selectable.every((row) => next.has(String(row[idField])));
      for (const row of selectable) {
        const key = String(row[idField]);
        if (allSelected) next.delete(key);
        else next.set(key, row);
      }
      return next;
    });
  }

  function buttons(operations: readonly Operation[] | undefined, row: AdminRow) {
    return operations?.filter((operation) => (operation.show?.(row) ?? true) &&
      (flags.billingGating || !operation.form?.path.includes('/admin/billing/')) &&
      Boolean(resolvePath(operation.path ?? operation.form!.path, row, parent, idField)))
      .map((operation) => <SettingButton key={operation.label[1]} label={t(...operation.label)} danger={operation.confirm}
        disabled={action.busy} onPress={() => perform(operation, row)} />);
  }

  return <SettingGroup title={label}>
    {resource.search && <SettingInput label={t('搜索', 'Search')} value={search} onChangeText={setSearch}
      onSubmitEditing={submitSearch} returnKeyType="search" autoCapitalize="none" />}
    <SettingActions>
      {resource.create && <SettingButton label={resource.create.method === 'PUT' ? t('设置价格', 'Set pricing') : t('新建', 'New')} primary
        onPress={() => openEditor(resource.create!, emptyRow, label, false)} disabled={action.busy} />}
      {resource.upload && <SettingButton label={t('上传文件', 'Upload file')} primary disabled={action.busy} onPress={uploadFile} />}
      {resource.search && <SettingButton label={t('搜索', 'Search')} onPress={submitSearch} />}
      {!!resource.filters?.length && <SettingButton label={t('筛选', 'Filter')} onPress={() => setFilters(true)} />}
      {resource.order && <SettingButton label={t('调整顺序', 'Reorder')} disabled={action.busy} onPress={() => setOrdering(true)} />}
      {!!resource.batch?.length && <SettingButton label={selecting ? t('取消选择', 'Cancel selection') : t('选择多项', 'Select multiple')}
        disabled={action.busy} onPress={() => { setSelecting(!selecting); setSelection(new Map()); }} />}
      {!resource.toolbarOnly && <SettingButton label={t('刷新', 'Refresh')} disabled={action.busy} onPress={data.retry} />}
      {buttons(resource.toolbar, root)}
    </SettingActions>
    {resource.path === '/admin/billing/model-prices' && <AdminPricingActions session={session} onSaved={data.retry} />}
    {selecting && <SettingActions>
      <SettingButton label={t('切换本页选择', 'Toggle page selection')} disabled={!selectable.length} onPress={selectPage} />
      <SettingButton primary label={t(`批量操作 · ${selection.size}`, `Batch actions · ${selection.size}`)}
        disabled={!selection.size} onPress={() => setBatchOpen(true)} />
    </SettingActions>}
    <ActionState state={action} />
    {!resource.toolbarOnly && (data.value === undefined ? <ResourceState error={data.error} retry={data.retry} /> : resource.singleton
      ? <>
        <Details row={item} fields={resource.details} />
        {resource.path === '/version' && <AdminReleaseCheck />}
        {resource.path === '/admin/billing/config' && <AdminNativeToolPricing session={session} config={item} onSaved={data.retry} />}
        {resource.edit && <SettingActions><SettingButton label={t('编辑', 'Edit')} disabled={action.busy}
          onPress={() => openEditor(resource.edit!, item, t('编辑', 'Edit'), true)} /></SettingActions>}
      </>
      : <>
        {resource.chart && <AdminStatisticsChart session={session} rows={visibleRows} trend={resource.chart === 'trend'}
          title={resource.title ?? 'name'} rank={resource.chart === 'trend' ? undefined : params[resource.chart] || 'cost'} />}
        {!visibleRows.length && <SettingNote>{t('暂无记录。', 'No records.')}</SettingNote>}
        {visibleRows.map((row, index) => <RecordRow
          key={`${row[idField] ?? row[resource.title ?? 'name'] ?? ''}:${index}`} title={titleFor(row)}
          subtitle={(resource.summary ?? []).map((key) => row[key] == null || row[key] === '' ? '' : display(row[key])).filter(Boolean).join(' · ')}
          checked={selecting && Boolean(row[idField]) && canChangeRow(row) ? selection.has(String(row[idField])) : undefined}
          onPress={selecting ? Boolean(row[idField]) && canChangeRow(row) ? () => toggleSelected(row) : undefined : () => setSelected(row)} />)}
        {(resource.paged || resource.localPage) && (page > 1 || total > page * limit) &&
          <SettingActions>
            <SettingButton label={t('上一页', 'Previous page')} disabled={page <= 1} onPress={() => setPage(page - 1)} />
            <SettingNote>{t(`第 ${page} 页`, `Page ${page}`)}</SettingNote>
            <SettingButton label={t('下一页', 'Next page')} disabled={total <= page * limit}
              onPress={() => setPage(page + 1)} />
          </SettingActions>}
      </>)}
    {filters && <ResourceFilters session={session} resource={resource} params={params} onClose={() => setFilters(false)}
      onApply={(next) => { setPage(1); setParams(next); setFilters(false); }} />}
    {selected && <SettingDialog title={titleFor(selected)} onClose={() => setSelected(undefined)}>
      {resource.chart && resource.chart !== 'trend' && <AdminStatisticsChart session={session} rows={asRows(selected.trend)}
        trend title="periodStart" />}
      <Details row={selected} fields={resource.details} />
      <SettingActions>
        {canChange && resource.edit && resolvePath(resource.edit.path, selected, parent, idField) &&
          <SettingButton label={t('编辑', 'Edit')} primary disabled={action.busy}
            onPress={() => openEditor(resource.edit!, selected, t('编辑', 'Edit'), true)} />}
        {resource.children?.filter(() => Boolean(selected[idField])).map((entry) => <SettingButton key={entry.label[1]}
          label={t(...entry.label)} disabled={action.busy} onPress={() => setChild(entry)} />)}
        {canChange && buttons(resource.actions, selected)}
        {resource.path === '/admin/billing/official-pricing/openrouter' && <OfficialPricingEditor
          session={session} offer={selected} onSaved={() => {
            setSelected(undefined);
            setResult({ title: t('应用官方价格', 'Apply official pricing'), data: undefined });
          }} />}
        {canChange && resource.remove && resolvePath(resource.remove, selected, parent, idField) &&
          <SettingButton label={t('删除', 'Delete')} danger disabled={action.busy} onPress={() => remove(selected)} />}
      </SettingActions>
      <ActionState state={action} />
    </SettingDialog>}
    {child && selected && <SettingDialog title={`${titleFor(selected)} · ${t(...child.label)}`} onClose={() => setChild(undefined)}>
      <ResourcePane session={session} resource={child} parent={String(selected[idField])} />
    </SettingDialog>}
    {editor && <AdminResourceForm key={editor.path} {...editor} session={session} onClose={() => setEditor(undefined)}
      onSaved={(payload) => {
        setEditor(undefined);
        data.retry();
        setResult({ title: editor.title, data: payload });
      }} />}
    {result && <SettingDialog title={result.title} onClose={() => setResult(undefined)}>
      {isRow(result.data) && Object.keys(result.data).some(canShowField)
        ? <Details row={result.data} fields={result.fields} />
        : <SettingNote>{t('操作已完成。', 'Action completed.')}</SettingNote>}
      {result.moderationEventID && isRow(result.data) && result.data.imagesAvailable === true && responseRows(result.data, 'images').map((image, position) =>
        <SettingButton key={String(image.index ?? position)} label={t(`下载证据图片 ${position + 1}`, `Download evidence image ${position + 1}`)}
          disabled={action.busy} onPress={() => {
            const id = encodeURIComponent(result.moderationEventID!);
            const index = encodeURIComponent(String(image.index ?? position));
            const evidenceName = `evidence-${position + 1}`;
            void action.run(() => download(session, `/admin/content-moderation/events/${id}/images/${index}`,
              { fileName: evidenceName, mimeType: image.mimeType }, evidenceName, t('设备当前无法分享文件。', 'Sharing is unavailable on this device.')));
          }} />)}
      <ActionState state={action} />
    </SettingDialog>}
    {ordering && resource.order && base && <OrderingDialog session={session} resource={resource} path={base}
      onClose={() => setOrdering(false)} onSaved={() => { setOrdering(false); data.retry(); }} />}
    {batchOpen && <AdminBatchOperations session={session} resource={resource} rows={[...selection.values()]} parent={parent}
      onClose={() => setBatchOpen(false)} onChanged={() => { setSelection(new Map()); setSelecting(false); data.retry(); }} />}
  </SettingGroup>;
}

function ResourceFilters({ session, resource, params, onApply, onClose }: {
  session: SessionHost; resource: Resource; params: Record<string, string>;
  onApply: (value: Record<string, string>) => void; onClose: () => void;
}) {
  const t = useSettingsText();
  const flags = useMobileCapabilities(session);
  const [draft, setDraft] = useState(params);
  const [rangeError, setRangeError] = useState(false);
  const statisticsRange = resource.filters?.some((field) => field.key === 'start_date');
  return <SettingDialog title={t('筛选', 'Filter')} onClose={onClose}>
    {statisticsRange && <SettingActions>{[7, 30, 90].map((days) => <SettingButton key={days}
      label={t(`最近 ${days} 天`, `Last ${days} days`)}
      onPress={() => { setRangeError(false); setDraft((previous) => ({ ...previous, ...calendarRange(days) })); }} />)}</SettingActions>}
    {resource.filters?.filter((field) => flags.multiUser || !['user_id', 'permission_group_id', 'actor_user_id'].includes(field.key))
      .filter((field) => flags.identityProviders || field.key !== 'identity_provider').map((field) => {
      const value = draft[field.key] ?? resource.defaults?.[field.key] ?? '';
      const title = t(...field.label);
      const update = (next: string) => {
        setRangeError(false);
        setDraft((previous) => ({
          ...previous, [field.key]: next,
          ...(statisticsRange && field.key === 'user_id' && next ? { permission_group_id: '' } : {}),
          ...(statisticsRange && field.key === 'permission_group_id' && next ? { user_id: '' } : {}),
        }));
      };
      if (field.relation) return <RelationInput key={field.key} session={session} label={title} relation={field.relation}
        draft={draft} value={value} onChange={(value) => update(String(value ?? ''))} />;
      if (field.choices) return <SettingPicker key={field.key} label={title} value={value} onChange={update}
        options={[
          ...(!resource.defaults?.[field.key] ? [{ value: '', label: t('全部', 'All') }] : []),
          ...field.choices.map(([value, label]) => ({ value, label: t(...label) })),
        ]} />;
      return <SettingInput key={field.key} label={title} value={value} onChangeText={update}
        autoCapitalize="none" autoCorrect={false} placeholder={/^(?:from|to|created_from|created_to|start_date|end_date)$/.test(field.key) ? 'YYYY-MM-DD' : undefined} />;
    })}
    {rangeError && <SettingNote error>{t('请填写有效的起止日期，范围最多 366 天。', 'Enter both dates and choose a range of up to 366 days.')}</SettingNote>}
    <SettingActions>
      <SettingButton label={t('应用筛选', 'Apply filters')} primary onPress={() => {
        if (statisticsRange && !validCalendarRange(draft.start_date?.trim() ?? '', draft.end_date?.trim() ?? '')) setRangeError(true);
        else onApply(draft);
      }} />
      <SettingButton label={t('重置筛选', 'Reset filters')} onPress={() => onApply(resource.search ? { [resource.search]: params[resource.search] ?? '' } : {})} />
    </SettingActions>
  </SettingDialog>;
}

function RecordRow({ title, subtitle, onPress, extra, checked }: { title: string; subtitle?: string; onPress?: () => void; extra?: ReactNode; checked?: boolean }) {
  const { colors } = useMobileTheme();
  return <Pressable accessibilityRole={checked !== undefined ? 'checkbox' : onPress ? 'button' : undefined}
    accessibilityState={checked === undefined ? undefined : { checked }} onPress={onPress} style={({ pressed }) => [
    styles.record, { borderColor: colors.border, backgroundColor: pressed ? colors.accentSurface : 'transparent' },
  ]}>
    <View style={styles.recordContent}>
      <Text style={{ color: colors.foreground, fontWeight: '600', fontSize: 14 }} numberOfLines={2}>{title}</Text>
      {!!subtitle && <Text style={{ color: colors.subtle, fontSize: 13, lineHeight: 17 }} numberOfLines={2}>{subtitle}</Text>}
    </View>
    {checked === true ? <Check size={19} color={colors.accent} />
      : checked === false ? <Square size={17} color={colors.subtle} />
      : extra ?? (onPress && <ChevronRight size={17} strokeWidth={1.6} color={colors.subtle} accessible={false} />)}
  </Pressable>;
}

function Details({ row, fields, depth = 0 }: { row: AdminRow; fields?: readonly string[]; depth?: number }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const keys = (fields ?? Object.keys(row)).filter((key) => canShowField(key) && row[key] != null && row[key] !== '');
  if (!keys.length) return depth ? null : <SettingNote>{t('暂无详情。', 'No details.')}</SettingNote>;
  return <>{keys.map((key) => {
    const title = t(...fieldLabel(key));
    const value = row[key];
    const objects = isRow(value) ? [value] : Array.isArray(value) ? value.filter(isRow) : [];
    if (objects.length) return <View key={key} style={styles.details}>
      <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: '600' }}>{title}</Text>
      {depth < 4 && objects.map((row, index) => <Details key={index} row={row} depth={depth + 1} />)}
    </View>;
    const text = typeof value === 'boolean' ? value ? t('是', 'Yes') : t('否', 'No')
      : typeof value === 'string' ? t(...choiceLabel(value)) : Array.isArray(value) ? value.join(', ') : String(value);
    return <View key={key} style={[styles.detail, { borderColor: colors.border }]}>
      <Text style={{ color: colors.subtle, fontSize: 13 }}>{title}</Text>
      <Text selectable style={{ color: colors.foreground, fontSize: 14, lineHeight: 20 }}>{text}</Text>
    </View>;
  })}</>;
}

function OrderingDialog({ session, resource, path, onClose, onSaved }: {
  session: SessionHost; resource: Resource; path: string; onClose: () => void; onSaved: () => void;
}) {
  const t = useSettingsText();
  const ordering = resource.order!;
  const children = ordering.children;
  const key = resource.key ?? 'id';
  const load = useCallback(async (signal: AbortSignal) => {
    const result: AdminRow[] = [];
    for (let page = 1; ; page++) {
      const url = withQuery(path, { ...resource.defaults, ...(resource.paged ? { page: String(page), page_size: '100' } : {}) });
      const data = await adminRequest(session, url, 'GET', undefined, signal);
      const items = responseRows(data, resource.collection);
      result.push(...items);
      if (!resource.paged || items.length === 0 || result.length >= (isRow(data) ? Number(data.total ?? result.length) : result.length)) break;
    }
    if (!children) return result.map((row) => ({ row, nested: [] }));
    const byOrder = (a: AdminRow, b: AdminRow) => Number(a.sortOrder) - Number(b.sortOrder) || Number(a.id) - Number(b.id);
    return Promise.all(result.sort(byOrder).map(async (row) => {
      const next = resolvePath(children.path, row, String(row[key]), key);
      const nested = next ? responseRows(await adminRequest(session, next, 'GET', undefined, signal)).sort(byOrder) : [];
      return { row, nested };
    }));
  }, [children, key, path, resource, session]);
  const data = useSettingsResource(load);
  const [draft, setDraft] = useState<{ row: AdminRow; nested: AdminRow[] }[]>();
  const [expanded, setExpanded] = useState<string>();
  const action = useSettingAction();
  const rows = draft ?? data.value;
  function move(index: number, direction: number, nestedIndex?: number) {
    if (!rows) return;
    const next = [...rows];
    if (nestedIndex !== undefined) {
      const nested = [...next[index].nested];
      const swap = nestedIndex + direction;
      [nested[swap], nested[nestedIndex]] = [nested[nestedIndex], nested[swap]];
      next[index] = { ...next[index], nested };
      setDraft(next);
      return;
    }
    const swap = index + direction;
    [next[swap], next[index]] = [next[index], next[swap]];
    setDraft(next);
  }
  return <SettingDialog title={t('调整顺序', 'Reorder')} onClose={onClose}>
    {rows ? rows.map(({ row, nested }, index) => <View key={String(row[key])}>
      <SettingItem title={`${index + 1}. ${row[resource.title ?? 'name'] || row[key]}`}>
        <SettingActions>
          <SettingButton label={t('上移', 'Up')} disabled={!index || action.busy} onPress={() => move(index, -1)} />
          <SettingButton label={t('下移', 'Down')} disabled={index === rows.length - 1 || action.busy} onPress={() => move(index, 1)} />
          {!!nested.length && <SettingButton label={t('工具', 'Tools')} onPress={() => setExpanded((current) =>
            current === String(row[key]) ? undefined : String(row[key]))} />}
        </SettingActions>
      </SettingItem>
      {expanded === String(row[key]) && children && <View style={styles.details}>
        {nested.map((item, toolIndex) => <SettingItem key={String(item.id)}
          title={`${toolIndex + 1}. ${item[children.title] || item.name || item.id}`}>
          <SettingActions>
            <SettingButton label={t('上移', 'Up')} disabled={!toolIndex || action.busy} onPress={() => move(index, -1, toolIndex)} />
            <SettingButton label={t('下移', 'Down')} disabled={toolIndex === nested.length - 1 || action.busy} onPress={() => move(index, 1, toolIndex)} />
          </SettingActions>
        </SettingItem>)}
      </View>}
    </View>) : <ResourceState error={data.error} retry={data.retry} />}
    <ActionState state={action} />
    <SettingActions><SettingButton label={t('保存顺序', 'Save order')} disabled={!draft || action.busy} primary onPress={() => {
      if (!draft) return;
      void action.run(async () => {
        await adminRequest(session, ordering.path, ordering.method, {
          [ordering.key]: draft.map(({ row, nested }) => children
            ? { [children.parentKey]: row[key], [children.childrenKey]: nested.map((item) => item.id) } : row[key]),
        });
        onSaved();
      });
    }} /></SettingActions>
  </SettingDialog>;
}

async function download(session: SessionHost, path: string, row: AdminRow, title: string, unavailable: string) {
  if (!await isAvailableAsync()) throw new Error(unavailable);
  const controller = new AbortController();
  const response = await session.request(`/api/v1${path}`, { signal: controller.signal });
  const type = response.headers.get('content-type')?.split(';')[0] || String(row.mimeType || 'application/octet-stream');
  const disposition = response.headers.get('content-disposition');
  let encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) try { encoded = decodeURIComponent(encoded); } catch { encoded = undefined; }
  const raw = encoded || disposition?.match(/filename="?([^";]+)"?/i)?.[1] || String(row.fileName || 'export');
  const safeName = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120).replace(/^\.+/, '') || 'export';
  const extension = type === 'application/zip' ? '.zip' : type === 'application/json' ? '.json' : type === 'image/png'
    ? '.png' : type === 'image/jpeg' ? '.jpg' : type === 'image/webp' ? '.webp' : '';
  const name = /\.[\w-]{1,12}$/.test(safeName) ? safeName : safeName + extension;
  const folder = new Directory(Paths.cache, `deeix-admin-${randomUUID()}`);
  folder.create();
  const destination = new File(folder, name);
  try {
    const file = await cacheResponse(response, name, controller.signal, destination);
    await shareAsync(file.uri, { mimeType: type, dialogTitle: title });
  } finally {
    clearCacheFile(destination);
    try { folder.delete(); } catch { /* Cache eviction can finish deleting the local export. */ }
  }
}

const styles = StyleSheet.create({
  section: { gap: 7 },
  tabs: { gap: 15, borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { minHeight: 43, justifyContent: 'center', borderBottomWidth: 2, paddingHorizontal: 1 },
  record: { flexDirection: 'row', alignItems: 'center', minHeight: 55, gap: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  recordContent: { flex: 1, minWidth: 0, gap: 4 },
  details: { gap: 6, paddingStart: 10 },
  detail: { gap: 4, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
});
