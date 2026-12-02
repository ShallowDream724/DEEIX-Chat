import type { AdminSection } from '@deeix/core';
import { randomUUID } from 'expo-crypto';
import { getDocumentAsync } from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { ArrowDownUp, ChevronDown, ChevronLeft, ChevronRight, CloudDownload, FileText, Funnel, Layers3, List, ListOrdered, Pencil, Plus, RefreshCw, Save, Search, Settings2, Trash2, Upload } from 'lucide-react-native';
import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { cacheResponse, clearCacheFile } from '../chat/ui/cache-file';
import { appendMultipartFile } from '../pictures/native-multipart';
import type { SessionHost } from '../session/host';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { settingRequest, useSettingsResource } from '../settings/api';
import { AboutSettings } from '../settings/AboutSettings';
import {
  ActionState, confirmSetting, ResourceState, SettingActions, SettingButton, SettingDialog,
  SettingInput, SettingItem, SettingNote, SettingPicker, SettingsLocale, useSettingAction, useSettingsText, useSettingsToast,
} from '../settings/controls';
import { SettingsField, SettingsSelect, SettingsTextInput } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminConfigSection, hasAdminConfig } from './AdminConfigSection';
import { AdminCircuitControl, useAdminCircuitSetting } from './AdminCircuitControl';
import { AdminBatchOperations } from './AdminBatchOperations';
import { AdminReleaseCheck } from './AdminReleaseCheck';
import { AdminPricingActions, OfficialPricingEditor } from './AdminPricingActions';
import { AdminNativeToolPricing } from './AdminNativeToolPricing';
import { AdminAction, AdminHeading, AdminOptionList, AdminPopoverAction, AdminSearch, AdminSeparator, AdminTableToolbar, AdminTabs, adminPageStyles } from './AdminPageControls';
import { AdminEditorOverlay } from './AdminEditorOverlay';
import { AdminModerationSettings } from './AdminModerationSettings';
import { AdminModelCreationForm } from './AdminModelCreationForm';
import { AdminModelMetadata, AdminModelSourceSummary } from './AdminModelFormFields';
import { AdminResourceForm, RelationInput, adminRequest } from './AdminResourceForm';
import { AdminResourceTable } from './AdminResourceTable';
import { AdminStatisticsDashboard } from './AdminStatisticsDashboard';
import { AdminUserAvatar } from './AdminUserAvatar';
import { canShowField, choiceLabel, fieldLabel, isRow, normalizeDay, resolvePath, responseRows, withQuery } from './admin-resource-data';
import { adminResources, usageStatisticsFilters } from './admin-resources';
import { logDetailGroups } from './admin-log-details';
import { loadAdminModelPrices, modelPricePath, toggleModelPrice } from './admin-model-prices';
import { useAdminTableData } from './use-admin-table-data';
import type { AdminRow, FormSpec, Operation, Resource } from './admin-types';

const emptyRow: AdminRow = {};

type AdminNavigation = (target: 'models' | 'upstreams') => void;

export function NativeAdminSection({ session, section, onNavigate }: { session: SessionHost; section: AdminSection; onNavigate?: AdminNavigation }) {
  const capabilities = useMobileCapabilities(session);
  return <SettingsLocale.Provider value={session.user.locale === 'en-US'}>
    <SectionBody key={section} session={session} section={section} onNavigate={onNavigate}
      billingGating={capabilities.billingGating} identityProviders={capabilities.identityProviders} multiUser={capabilities.multiUser}
      contentModeration={capabilities.contentModeration} />
  </SettingsLocale.Provider>;
}

function SectionBody({ session, section, onNavigate, billingGating, identityProviders, multiUser, contentModeration }: {
  session: SessionHost; section: AdminSection; onNavigate?: AdminNavigation;
  billingGating: boolean; identityProviders: boolean; multiUser: boolean; contentModeration: boolean;
}) {
  const resources = (adminResources[section] ?? []).filter((resource) => (
    (billingGating || !/\/(?:plans|redemptions|redemption-codes|payment-orders)$/.test(resource.path)) &&
    (identityProviders || resource.path !== '/admin/auth/providers') &&
    (multiUser || resource.path !== '/admin/user-auth-events') &&
    ((contentModeration && session.user.role === 'superadmin') || !resource.path.startsWith('/admin/content-moderation/'))
  ));
  const find = (path: string) => resources.find((resource) => resource.path === path);
  const pane = (resource: Resource | undefined, options?: PaneOptions) =>
    resource && <ResourcePane key={resource.path} session={session} resource={resource} {...options} />;
  const byPath = (path: string, options?: PaneOptions) => pane(find(path), options);
  const combine = (items: readonly ReactNode[]) => items.filter(Boolean).map((item, index) =>
    <Fragment key={index}>{index > 0 && <AdminSeparator compact />}{item}</Fragment>);

  switch (section) {
    case 'statistics':
      return <AdminStatisticsDashboard session={session} moderation={contentModeration}
        renderFilters={(props) => <ResourceFilters session={session} resource={usageStatisticsFilters} {...props} />} />;
    case 'logs':
      return <LogCenter session={session} resources={resources} />;
    case 'models':
      return byPath('/admin/llm/models', { related: resources.slice(1) });
    case 'content-moderation':
      if (!contentModeration || session.user.role !== 'superadmin') return null;
      return <View style={styles.section}>{combine([
        <AdminModerationSettings session={session} />,
        byPath('/admin/content-moderation/events'),
        byPath('/admin/content-moderation/stats'),
      ])}</View>;
    case 'knowledge-bases':
      return <AdminConfigSection session={session} section={section}
        slots={{ 'knowledge-base-list': byPath('/admin/knowledge-bases', { related: resources.slice(1) }) }} />;
    case 'user-keys':
      return <AdminConfigSection session={session} section={section} slots={{ 'user-keys-list': pane(resources[0]) }} />;
    case 'upstreams':
      return <AdminConfigSection session={session} section={section} slots={{
        'upstreams-list': pane(resources[0]),
      }} />;
    case 'login':
      return <AdminConfigSection session={session} section={section}
        slots={{ 'login-providers': byPath('/admin/auth/providers'), 'login-events': byPath('/admin/user-auth-events') }} />;
    case 'tools':
      return <AdminConfigSection session={session} section={section} slots={{
        'mcp-servers': byPath('/admin/mcp/servers'),
        'tools-skills': byPath('/admin/skills'),
      }} />;
    case 'files':
      return <AdminConfigSection session={session} section={section} slots={{
        'files-embedding': byPath('/admin/settings/embedding/status', { related: resources.filter((item) => item.path.endsWith('/tasks')) }),
      }} />;
    case 'conversation': {
      const operation = adminResources.logs?.find((item) => item.toolbarOnly)?.toolbar?.find((action) => action.download);
      const exportResource = operation ? {
        label: ['导出对话', 'Export conversations'] as const, path: '/admin/conversations/export', toolbarOnly: true, toolbar: [operation],
      } : undefined;
      return <AdminConfigSection session={session} section={section} slots={{
        'conversation-prompts': <ResourceTabs session={session} resources={resources} />,
        'conversation-export': pane(exportResource, { hideHeading: true }),
      }} />;
    }
    case 'billing':
      return <AdminConfigSection session={session} section={section} slots={{
        'billing-tables': <View style={styles.section}>
          {combine([
            byPath('/admin/billing/redemption-codes'), byPath('/admin/billing/plans'),
            byPath('/admin/billing/model-prices', { related: resources.filter((item) => item.path.includes('/official-pricing/')) }),
            byPath('/admin/billing/config'), byPath('/admin/mcp/servers'),
          ])}
        </View>,
      }} />;
    case 'about':
      return <AboutSettings session={session} admin versionActions={<AdminReleaseCheck />}>
        <AdminConfigSection session={session} section={section} />
      </AboutSettings>;
    default:
      return <View style={styles.section}>
        {hasAdminConfig(section) && <AdminConfigSection section={section} session={session} onNavigate={onNavigate} />}
        {combine(resources.map((item) => pane(item)))}
      </View>;
  }
}

function LogCenter({ session, resources }: { session: SessionHost; resources: readonly Resource[] }) {
  const t = useSettingsText();
  const logs = resources.filter((item) => !item.toolbarOnly);
  const ops = resources.find((item) => item.toolbarOnly)?.toolbar;
  const [active, setActive] = useState(logs[0]?.path ?? '');
  const [cleaning, setCleaning] = useState(false);
  const [revision, setRevision] = useState(0);
  const current = logs.find((item) => item.path === active) ?? logs[0];
  if (!current) return null;
  const cleanup = ops?.find((operation) => operation.form);
  return <View style={adminPageStyles.page}>
    <AdminHeading title={t('日志中心', 'Log center')} actions={cleanup &&
      <AdminAction label={t(...cleanup.label)} icon={Trash2} danger onPress={() => setCleaning(true)} />} />
    <AdminTabs value={current.path} onChange={setActive} options={logs.map((item) => ({ value: item.path, label: t(...item.label) }))} />
    <ResourcePane key={current.path + revision} resource={current} session={session} hideHeading />
    {cleaning && cleanup?.form && <AdminResourceForm session={session} form={cleanup.form} row={emptyRow}
      path={cleanup.form.path} title={t(...cleanup.label)} existing={false} confirm={cleanup.confirm}
      onClose={() => setCleaning(false)} onSaved={() => { setCleaning(false); setRevision((previous) => previous + 1); }} />}
  </View>;
}

type Editor = { form: FormSpec; row: AdminRow; title: string; path: string; prefill?: string; existing: boolean; confirm?: boolean };
type Result = { title: string; data: unknown; fields?: readonly string[]; failures?: readonly string[]; moderationEventID?: string };
const pageSize = 25;
const sizeChoices = [25, 50, 100, 200, 500, 1000] as const;
type PaneOptions = { hideHeading?: boolean; inline?: boolean; related?: readonly Resource[] };

function ResourcePane({ session, resource, parent, hideHeading = false, inline = false, related, onMutated }: {
  session: SessionHost; resource: Resource; parent?: string; onMutated?: () => void;
} & PaneOptions) {
  const t = useSettingsText();
  const toast = useSettingsToast();
  const { colors } = useMobileTheme();
  const flags = useMobileCapabilities(session);
  const { width } = useWindowDimensions();
  const [params, setParams] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(resource.size ?? pageSize);
  const [selected, setSelected] = useState<AdminRow>();
  const [child, setChild] = useState<Resource>();
  const [expandedModel, setExpandedModel] = useState<string>();
  const [accessory, setAccessory] = useState<Resource>();
  const [presentation, setPresentation] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [managingModelSources, setManagingModelSources] = useState(false);
  const [sourceRevision, setSourceRevision] = useState(0);
  const [result, setResult] = useState<Result>();
  const [ordering, setOrdering] = useState(false);
  const [selection, setSelection] = useState<Map<string, AdminRow>>(() => new Map());
  const [toolPrices, setToolPrices] = useState<Record<string, string>>({});
  const models = resource.path === '/admin/llm/models';
  const upstreams = resource.path === '/admin/llm/upstreams';
  const users = resource.path === '/admin/users';
  const llmList = models || upstreams;
  const action = useSettingAction();
  const circuit = useAdminCircuitSetting(session, llmList);
  const idField = resource.key ?? 'id';
  const canChangeRow = (row: AdminRow) => resource.canChange?.(row, session.user.role) ?? true;
  const canChange = !selected || canChangeRow(selected);
  const label = t(...resource.label);
  const base = resolvePath(resource.path, emptyRow, parent);
  const query = Object.fromEntries(Object.entries(params).filter(([key]) => resource.path !== modelPricePath && (!resource.localPage || key !== resource.search)).map(([key, value]) => [
    key, /^(?:created_from|created_to|from|to)$/.test(key) ? normalizeDay(value.trim(), key.endsWith('to')) : value,
  ]));
  const path = base ? withQuery(base, {
    ...resource.defaults, ...resource.query?.(), ...query,
    ...(resource.paged ? { page: String(page), page_size: String(limit) } : {}),
  }) : undefined;
  const load = useCallback((signal: AbortSignal) => {
    if (!path) return Promise.resolve(undefined);
    if (resource.layout === 'mcp-pricing') return loadMCPPrices(session, path, signal);
    if (resource.path === modelPricePath) return loadAdminModelPrices(session, signal);
    return adminRequest(session, path, 'GET', undefined, signal);
  }, [path, resource.layout, resource.path, session]);
  const data = useAdminTableData(load, Boolean(path) && !resource.toolbarOnly);
  const loadBillingMode = useCallback((signal: AbortSignal) => settingRequest<{ config?: { mode?: string } }>(
    session, '/admin/billing/config', 'GET', undefined, signal,
  ), [session]);
  const billingMode = useSettingsResource(loadBillingMode, resource.path === '/admin/users').value?.config?.mode ?? 'self';
  const root = isRow(data.value) ? data.value : emptyRow;
  const rows = resource.singleton ? [] : responseRows(data.value, resource.collection);
  const editingModel = models && editor && editor.form === resource.edit
    ? rows.find((row) => row[idField] === editor.row[idField]) ?? editor.row : undefined;
  const localSearch = resource.localPage && resource.search ? params[resource.search]?.trim().toLowerCase() : undefined;
  const searchableRows = resource.path === modelPricePath ? rows.filter((row) => {
    const availability = params.availability ?? resource.defaults?.availability;
    if (availability && availability !== 'all' && row.modelAvailable !== (availability === 'active')) return false;
    if (params.priced && row.pricingConfigured !== (params.priced === 'true')) return false;
    return !params.vendor || row.vendor === params.vendor || row.modelVendor === params.vendor;
  }) : rows;
  const filteredRows = !localSearch ? searchableRows : searchableRows.filter((row) => [resource.title ?? 'name', ...(resource.summary ?? [])]
    .some((key) => String(row[key] ?? '').toLowerCase().includes(localSearch)));
  const visibleRows = resource.localPage ? filteredRows.slice((page - 1) * limit, page * limit) : filteredRows;
  const selectable = visibleRows.filter((row) => Boolean(row[idField]) && canChangeRow(row));
  const total = resource.localPage ? filteredRows.length : Number(root.total ?? 0);
  const item = resource.singleton && isRow(root[resource.collection ?? '']) ? root[resource.collection!] as AdminRow : root;
  const titleFor = (row: AdminRow) => {
    const primary = row[resource.title ?? 'name'] || row.name || row.title || row.platformModelName || row[idField];
    return String(primary || label);
  };
  const searchField = resource.search;
  const activeFilters = (resource.filters ?? []).filter((field) => params[field.key] && params[field.key] !== resource.defaults?.[field.key]).length;
  useEffect(() => {
    if (!data.value || !(resource.paged || resource.localPage)) return;
    const last = Math.max(1, Math.ceil(total / limit));
    if (page > last) setPage(last);
  }, [data.value, limit, page, resource.localPage, resource.paged, total]);
  useEffect(() => {
    if (!searchField) return;
    const timer = setTimeout(() => {
      setParams((previous) => {
        const value = search.trim();
        if ((previous[searchField] ?? '') === value) return previous;
        return { ...previous, [searchField]: value };
      });
      setPage(1);
    }, 240);
    return () => clearTimeout(timer);
  }, [search, searchField]);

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
        if (operation.method !== 'GET') onMutated?.();
      }
    }, operation.method === 'GET' ? undefined : t('操作已完成。', 'Action completed.'));
    if (operation.confirm) {
      confirmSetting(title, row === root ? t('确认执行此操作？', 'Run this action?') : titleFor(row), {
        cancel: t('取消', 'Cancel'), confirm: t('确认', 'Confirm'),
      }, onRun);
    } else onRun();
  }

  function remove(row: AdminRow) {
    if (!resource.remove || !canChangeRow(row) || resource.path === '/admin/permission-groups' && row.isDefault === true) return;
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

  function visibleOperations(operations: readonly Operation[] | undefined, row: AdminRow) {
    return operations?.filter((operation) => (operation.show?.(row) ?? true) &&
      (flags.billingGating || !operation.form?.path.includes('/admin/billing/')) &&
      (!upstreams || !operation.path?.includes('/circuit/') || circuit.enabled && operation.path.endsWith(row.circuitOpen ? '/reset' : '/open')) &&
      Boolean(resolvePath(operation.path ?? operation.form!.path, row, parent, idField)));
  }

  function buttons(operations: readonly Operation[] | undefined, row: AdminRow) {
    return visibleOperations(operations, row)?.map((operation) => <SettingButton key={operation.label[1]} label={t(...operation.label)} danger={operation.confirm}
        disabled={action.busy} onPress={() => perform(operation, row)} />);
  }

  const special = {
    models,
    upstreams,
    embedding: resource.path === '/admin/settings/embedding/status',
    nativePrice: resource.path === '/admin/billing/config',
    mcpPrice: resource.layout === 'mcp-pricing',
  };
  const createTitle = models ? t('新建模型', 'Create model') : upstreams ? t('新建上游', 'Create upstream')
    : users ? t('新增账户', 'Create account') : label;
  const editTitle = models ? t('编辑模型', 'Edit model') : upstreams ? t('编辑上游', 'Edit upstream')
    : users ? t('编辑账户', 'Edit account') : t('编辑', 'Edit');
  const inlineFields = resource.path === '/admin/announcements' ? ['status', 'pinned']
    : resource.path === modelPricePath ? ['isFree']
    : resource.path === '/admin/llm/models' || resource.path === '/admin/llm/upstreams' || resource.path === '/admin/llm/models/:parent/sources' ? ['status']
    : resource.path === '/admin/prompt-presets' || resource.path === '/admin/skills' || resource.path === '/admin/ui-components' ? ['enabled'] : undefined;
  const editRow = (row: AdminRow) => {
    if (resource.edit && canChangeRow(row)) openEditor(resource.edit, row, editTitle, true);
    else setSelected(row);
  };
  function inlineValue(row: AdminRow, field: string, value: boolean | string) {
    if (resource.path === modelPricePath && field === 'isFree') {
      perform({ label: fieldLabel(field), path: modelPricePath, method: 'PUT', body: () => toggleModelPrice(row, value === true) }, row);
      return;
    }
    const target = resource.path === '/admin/users' && field === 'status' ? '/admin/users/:id/status' : resource.edit?.path;
    if (!target || !canChangeRow(row)) return;
    perform({
      label: fieldLabel(field), path: target, method: 'PATCH', body: () => ({ [field]: value }),
    }, row);
  }
  function showChild(row: AdminRow, child: Resource) {
    setSelected(row);
    setChild(child);
  }
  function rowMenu(row: AdminRow, close: () => void) {
    const execute = (next: () => void) => { close(); next(); };
    const canChange = canChangeRow(row);
    return <>
      {llmList && resource.edit && <AdminAction label={editTitle} icon={Pencil} menuItem disabled={action.busy || !canChange}
        onPress={() => execute(() => editRow(row))} />}
      {!llmList && <AdminAction label={t('查看详情', 'View details')} icon={FileText} menuItem onPress={() => execute(() => setSelected(row))} />}
      {resource.children?.filter(() => Boolean(row[idField])).map((entry, index) => <AdminAction key={entry.label[1]}
        label={special.models ? t('查看上游来源', 'View upstream sources') : special.upstreams
          ? index === 0 ? t('管理模型', 'Manage models') : t('同步远端模型', 'Sync remote models') : t(...entry.label)}
        icon={special.models ? List : special.upstreams ? index === 0 ? Settings2 : CloudDownload : undefined}
        menuItem disabled={action.busy} onPress={() => execute(() => showChild(row, entry))} />)}
      {canChange && visibleOperations(resource.actions, row)?.map((operation) => <AdminAction key={operation.label[1]} label={t(...operation.label)}
        menuItem danger={operation.confirm} disabled={action.busy} onPress={() => execute(() => perform(operation, row))} />)}
      {llmList && canChange && <AdminAction label={row.status === 'active' ? t('停用', 'Disable') : t('启用', 'Enable')} menuItem
        disabled={action.busy} onPress={() => execute(() => inlineValue(row, 'status', row.status === 'active' ? 'inactive' : 'active'))} />}
      {llmList && <AdminAction label={t('查看详情', 'View details')} icon={FileText} menuItem onPress={() => execute(() => setSelected(row))} />}
      {canChange && resource.remove && <AdminAction label={t('删除', 'Delete')} icon={Trash2} menuItem danger disabled={action.busy}
        onPress={() => execute(() => remove(row))} />}
    </>;
  }
  const priceEntries = Object.entries(toolPrices);
  const invalidPrice = priceEntries.some(([, value]) => !value.trim() || !Number.isSafeInteger(Math.round(Number(value) * 1e9)) || Number(value) < 0);
  function saveToolPrices() {
    void action.run(async () => {
      const outcomes = await Promise.allSettled(priceEntries.map(([id, value]) =>
        adminRequest(session, `/admin/mcp/tools/${encodeURIComponent(id)}`, 'PATCH', { priceNanousd: Math.round(Number(value) * 1e9) })));
      const failed = outcomes.flatMap((item, index) => item.status === 'rejected' ? [priceEntries[index]] : []);
      setToolPrices(Object.fromEntries(failed));
      if (failed.length !== priceEntries.length) data.retry();
      if (failed.length) throw new Error(t(`有 ${failed.length} 项价格未能保存。`, `${failed.length} prices could not be saved.`));
    }, t('已保存。', 'Saved.'));
  }
  function customCell(row: AdminRow, column: string) {
    if (users && column === 'username') {
      const avatar = String(row.avatarURL ?? '');
      const username = String(row.username ?? '');
      const displayName = String(row.displayName ?? '');
      return <View style={styles.accountCell}>
        <AdminUserAvatar origin={session.origin} publicID={String(row.publicID ?? '')} username={username} displayName={displayName}
          value={avatar} size={28} disabled={action.busy || !canChangeRow(row)}
          onChange={(next) => { if (next !== avatar) inlineValue(row, 'avatarURL', next); }} />
        <Pressable accessibilityRole="button" onPress={() => setSelected(row)} style={styles.accountNameLink}>
          <Text numberOfLines={1} style={[styles.accountName, { color: colors.foreground }]}>
            {displayName || '—'}<Text style={{ color: colors.subtle, fontWeight: '400' }}>{'  /  '}{username ? `@${username}` : '—'}</Text>
          </Text>
        </Pressable>
      </View>;
    }
    if (special.mcpPrice && column === 'priceNanousd') {
      const id = String(row[idField]);
      const saved = String(Number(row.priceNanousd ?? 0) / 1e9);
      return <SettingsTextInput accessibilityLabel={t(`${titleFor(row)} 的价格`, `Price for ${titleFor(row)}`)}
        value={toolPrices[id] ?? saved} editable={!action.busy} keyboardType="decimal-pad" style={styles.inlineNumber}
        onChangeText={(value) => setToolPrices((current) => {
          const next = { ...current };
          if (value === saved) delete next[id];
          else next[id] = value;
          return next;
        })} />;
    }
    const options = resource.path === '/admin/users' && column === 'role'
      ? ['user', 'admin', ...(session.user.role === 'superadmin' ? ['superadmin'] : [])]
      : resource.path === '/admin/users' && column === 'status'
        ? ['pending_activation', 'active', 'locked', 'suspended', 'deactivated']
        : special.models && column === 'accessScope' ? ['public', 'internal'] : undefined;
    if (!options || !canChangeRow(row)) return undefined;
    if (special.models && column === 'accessScope') {
      const value = row.accessScope === 'internal' ? 'internal' : 'public';
      const choices = [{ value: 'public', label: t('全平台', 'Platform-wide') }, { value: 'internal', label: t('内部任务', 'Internal tasks') }];
      return <AdminPopoverAction label={choices.find((choice) => choice.value === value)!.label}
        accessibilityLabel={t(`${titleFor(row)} 可用范围`, `Access scope for ${titleFor(row)}`)} icon={ChevronDown}
        variant="select" outline disabled={action.busy} minWidth={110}>
        {(close) => <AdminOptionList value={value} options={choices} onChange={(next) => {
          close();
          if (next !== value) inlineValue(row, column, next);
        }} />}
      </AdminPopoverAction>;
    }
    return <SettingsSelect label={t(...fieldLabel(column))} value={String(row[column] ?? '')} disabled={action.busy}
      options={options.map((value) => ({ value, label: t(...choiceLabel(value)) }))} onChange={(value) => inlineValue(row, column, value)} />;
  }
  const relatedActions = !special.embedding && !special.models && related?.map((item) =>
    <AdminAction key={item.path} label={t(...item.label)} variant="toolbar" onPress={() => setAccessory(item)} />);
  const operations = resource.toolbar?.filter((operation) => operation.show?.(root) ?? true)
    .filter((operation) => !special.embedding || !operation.path?.includes('include_empty=true') || Number(item.emptyCount) > 0);
  const toolbarActions = (fileActions?: ReactNode) => <>
    {!resource.toolbarOnly && !special.nativePrice && <AdminAction label={t('刷新', 'Refresh')} icon={RefreshCw} iconOnly variant="toolbar"
      disabled={action.busy || data.loading} onPress={data.retry} />}
    {fileActions}
    {special.models && !!related?.length && <AdminAction label={t('分组', 'Groups')} icon={Layers3} outline variant="toolbar"
      onPress={() => setPresentation(true)} />}
    {resource.order && <AdminAction label={special.models ? t('顺序', 'Order') : t('显示顺序', 'Display order')} icon={ListOrdered}
      iconOnly={!special.models && width < 640} outline variant="toolbar" disabled={action.busy || data.loading} onPress={() => setOrdering(true)} />}
    {resource.path !== modelPricePath && relatedActions}
    {operations?.map((operation) => users ? <AdminPopoverAction key={operation.label[1]} label={t('导入', 'Import')} icon={Upload} outline
      variant="toolbar" disabled={action.busy}>
      {(close) => <AdminAction label="OpenWebUI" menuItem onPress={() => { close(); perform(operation, root); }} />}
    </AdminPopoverAction> : <AdminAction key={operation.label[1]} label={t(...operation.label)} variant="toolbar"
      danger={operation.confirm} disabled={action.busy || special.embedding && item.reindexRunning === true} onPress={() => perform(operation, root)} />)}
    {special.mcpPrice && priceEntries.length > 0 && <AdminAction label={t('保存', 'Save')} icon={Save} primary variant="toolbar"
      disabled={action.busy || invalidPrice} onPress={saveToolPrices} />}
    {resource.create && <AdminAction label={resource.create.method === 'PUT' ? t('设置价格', 'Set pricing') : llmList || users ? t('新增', 'Create') : t('新建', 'New')} icon={Plus} primary variant="toolbar"
      onPress={() => openEditor(resource.create!, emptyRow, createTitle, false)} disabled={action.busy || llmList && data.loading} />}
    {resource.upload && <AdminAction label={t('上传文件', 'Upload file')} icon={Upload} primary variant="toolbar" disabled={action.busy} onPress={uploadFile} />}
  </>;
  const hasTools = Boolean(resource.search || resource.filters?.length || resource.sort?.length || resource.batch?.length);
  const showHeading = !hideHeading && !special.nativePrice;
  const showToolbar = !inline && !special.nativePrice;
  const heading = models ? t('模型管理', 'Model management') : upstreams ? t('上游管理', 'Upstream management')
    : users ? t('账户管理', 'Account management') : label;
  const paginating = (resource.paged || resource.localPage) && (!inline || total > limit);
  const pageCount = Math.max(1, Math.ceil(total / limit));
  const sourceResource = special.models ? resource.children?.[0] : undefined;
  const editingModelID = editingModel?.[idField];
  const editingModelSources = sourceResource && editingModelID ? resolvePath(sourceResource.path, emptyRow, String(editingModelID)) : undefined;
  const searchPlaceholder = resource.searchPlaceholder ? t(...resource.searchPlaceholder) : t('搜索', 'Search');
  const choosePage = (next: number) => {
    if (next < 1 || next > Math.max(1, Math.ceil(total / limit))) return;
    setPage(next);
  };
  const useSheet = resource.path.startsWith('/admin/llm/') || resource.path.startsWith('/admin/knowledge-bases') ||
    ['/admin/users', '/admin/permission-groups', '/admin/call-logs', '/admin/error-logs', '/admin/audit-logs', '/admin/redemptions',
      '/admin/payment-orders', '/admin/conversation-events', '/admin/user-auth-events', '/admin/content-moderation/events'].includes(resource.path);
  const renderToolbar = (fileActions?: ReactNode) => <AdminTableToolbar
    title={showHeading && !llmList ? heading : undefined}
    actions={toolbarActions(fileActions)}
    tools={hasTools && <>
      {resource.search && (width < 768
        ? <AdminPopoverAction label={t('搜索', 'Search')} icon={Search} iconOnly={width < 640} badge={Number(!!search.trim())} minWidth={320} variant="toolbar">
          {(close) => <>
            <SettingNote>{t('搜索', 'Search')}</SettingNote>
            <AdminSearch full placeholder={searchPlaceholder} value={search} onChange={setSearch}
              onSubmit={() => { submitSearch(); close(); }} />
          </>}
        </AdminPopoverAction>
        : <AdminSearch placeholder={searchPlaceholder} value={search} onChange={setSearch} onSubmit={submitSearch} />)}
      {!!resource.filters?.length && <AdminPopoverAction label={t('筛选', 'Filter')} icon={Funnel} iconOnly={width < 640} badge={activeFilters}
        variant="toolbar" minWidth={240} disabled={data.loading}>{(close) =>
          <ResourceFilters session={session} resource={resource} params={params} circuitEnabled={upstreams && circuit.enabled}
            onChange={llmList || users ? (key, value) => { setPage(1); setParams((previous) => ({ ...previous, [key]: value })); } : undefined}
            onApply={(next) => { setPage(1); setParams(next); close(); }} />}</AdminPopoverAction>}
      {!!resource.sort?.length && <AdminPopoverAction label={t('排序', 'Sort')} icon={ArrowDownUp} iconOnly={width < 640} minWidth={160}
        disabled={data.loading} variant="toolbar">
        {(close) => <AdminOptionList value={params.sort ?? resource.defaults?.sort ?? resource.sort![0][0]}
          options={resource.sort!.map(([value, label]) => ({ value, label: t(...label) }))} onChange={(value) => {
            setPage(1);
            setParams((previous) => ({ ...previous, sort: value }));
            close();
          }} />}
      </AdminPopoverAction>}
      {!!resource.batch?.length && <AdminBatchOperations session={session} resource={resource} rows={[...selection.values()]} parent={parent}
        compact={width < 640} disabled={action.busy || data.loading} onChanged={() => {
          setSelection(new Map());
          data.retry();
          onMutated?.();
        }} />}
      {resource.path === modelPricePath && relatedActions}
    </>} />;
  return <View style={llmList ? adminPageStyles.page : styles.section}>
    {showHeading && llmList && <AdminHeading title={heading} actions={<AdminCircuitControl setting={circuit} onSaved={() => {
      if (upstreams && params.status === 'circuit') {
        setParams((previous) => ({ ...previous, status: '' }));
        setPage(1);
      }
      data.retry();
    }} />} />}
    {showToolbar && (resource.path === modelPricePath
      ? <AdminPricingActions session={session} onSaved={data.retry} compact={width < 640} renderToolbar={renderToolbar} />
      : renderToolbar())}
    <ActionState state={action} />
    {data.error && data.value !== undefined && <ResourceState error={data.error} retry={data.retry} />}
    {!resource.toolbarOnly && (data.value === undefined && (resource.singleton || data.error) ? <ResourceState error={data.error} retry={data.retry} /> : resource.singleton
      ? <>
        {special.embedding ? <EmbeddingSummary status={item} onOpen={(bucket) => {
          const tasks = related?.[0];
          if (tasks) setAccessory({ ...tasks, defaults: { ...tasks.defaults, bucket } });
        }} /> : special.nativePrice ? <AdminNativeToolPricing session={session} config={item} onSaved={data.retry} />
          : <Details row={item} fields={resource.details} />}
        {resource.edit && <SettingActions><SettingButton label={t('编辑', 'Edit')} disabled={action.busy}
          onPress={() => openEditor(resource.edit!, item, t('编辑', 'Edit'), true)} /></SettingActions>}
      </>
      : <>
        <AdminResourceTable key={JSON.stringify([path, params, page, limit])} resource={resource} rows={visibleRows} inline={inline}
          locale={session.user.locale || 'zh-CN'} origin={session.origin} titleFor={titleFor}
          onOpen={setSelected} onEdit={resource.edit && !special.mcpPrice ? editRow : undefined} onRemove={resource.remove ? remove : undefined}
          sources={sourceResource ? {
            open: expandedModel,
            toggle: (row) => { const id = String(row[idField]); setExpandedModel((previous) => previous === id ? undefined : id); },
            render: (row) => <ResourcePane session={session} resource={sourceResource} parent={String(row[idField])}
              hideHeading inline onMutated={data.retry} />,
          } : undefined}
          menu={rowMenu} canEdit={canChangeRow} customCell={customCell}
          hiddenColumns={resource.path !== '/admin/users' ? undefined
            : billingMode === 'self' ? ['subscriptionStatus', 'billingBalanceUSD'] : billingMode !== 'period' ? ['subscriptionStatus'] : undefined}
          busy={action.busy} loading={data.loading} inlineFields={inlineFields} circuitEnabled={circuit.enabled}
          onChange={(row, field, checked) => inlineValue(row, field, field === 'status' ? checked ? 'active' : 'inactive' : checked)}
          selection={resource.batch?.length ? {
            enabled: (row) => Boolean(row[idField]) && canChangeRow(row), row: (row) => selection.has(String(row[idField])),
            all: selectable.length > 0 && selectable.every((row) => selection.has(String(row[idField]))),
            some: selectable.some((row) => selection.has(String(row[idField]))),
            toggleRow: toggleSelected, toggleAll: selectPage,
          } : undefined} />
        {paginating && <View style={adminPageStyles.footer}>
          <SettingNote>{t(`共 ${total} 条，第 ${Math.min(page, pageCount)} / ${pageCount} 页`,
            `${total} total, page ${Math.min(page, pageCount)} / ${pageCount}`)}</SettingNote>
          <View style={styles.pageControls}>
            <AdminAction label={t('上一页', 'Previous page')} icon={ChevronLeft} iconOnly variant="pagination"
              disabled={data.loading || page <= 1} onPress={() => choosePage(page - 1)} />
            <AdminPopoverAction label={t(`每页 ${limit} 条`, `${limit} per page`)} minWidth={88} variant="pagination" disabled={data.loading}>
              {(close) => <AdminOptionList value={String(limit)} options={sizeChoices.map((size) =>
                ({ value: String(size), label: t(`每页 ${size} 条`, `${size} per page`) }))} onChange={(value) => {
                setPage(1);
                setLimit(Number(value));
                close();
              }} />}
            </AdminPopoverAction>
            <AdminAction label={t('下一页', 'Next page')} icon={ChevronRight} iconOnly variant="pagination"
              disabled={data.loading || page >= pageCount} onPress={() => choosePage(page + 1)} />
          </View>
        </View>}
      </>)}
    {selected && !child && <AdminEditorOverlay title={titleFor(selected)} side={useSheet} onClose={() => setSelected(undefined)}>
      <ResourceDetails resource={resource} row={selected} />
      <SettingActions>
        {canChange && resource.edit && resolvePath(resource.edit.path, selected, parent, idField) &&
          <SettingButton label={t('编辑', 'Edit')} primary disabled={action.busy}
            onPress={() => openEditor(resource.edit!, selected, editTitle, true)} />}
        {resource.children?.filter(() => Boolean(selected[idField])).map((entry) => <SettingButton key={entry.label[1]}
          label={t(...entry.label)} disabled={action.busy} onPress={() => setChild(entry)} />)}
        {canChange && buttons(resource.actions, selected)}
        {resource.path === '/admin/billing/official-pricing/openrouter' && <OfficialPricingEditor
          session={session} offer={selected} onSaved={() => {
            setSelected(undefined);
            setResult({ title: t('应用官方价格', 'Apply official pricing'), data: undefined });
          }} />}
        {canChange && resource.remove && resolvePath(resource.remove, selected, parent, idField) &&
          !(resource.path === '/admin/permission-groups' && selected.isDefault === true) &&
          <SettingButton label={t('删除', 'Delete')} danger disabled={action.busy} onPress={() => remove(selected)} />}
      </SettingActions>
      <ActionState state={action} />
    </AdminEditorOverlay>}
    {child && selected && <AdminEditorOverlay title={`${titleFor(selected)} · ${t(...child.label)}`} side={useSheet} width={680} onClose={() => setChild(undefined)}>
      <ResourcePane session={session} resource={child} parent={String(selected[idField])} hideHeading onMutated={data.retry} />
    </AdminEditorOverlay>}
    {accessory && <AdminEditorOverlay title={t(...accessory.label)} width={800} onClose={() => setAccessory(undefined)}>
      <ResourcePane session={session} resource={accessory} hideHeading />
    </AdminEditorOverlay>}
    {presentation && related && <AdminEditorOverlay title={t('模型展示管理', 'Model presentation')} width={760} onClose={() => setPresentation(false)}>
      <ResourceTabs session={session} resources={related} />
    </AdminEditorOverlay>}
    {editor && (editor.form === resource.create && sourceResource?.create
      ? <AdminModelCreationForm key={editor.path} session={session} form={editor.form} path={editor.path} title={editor.title}
        bindingForm={sourceResource.create} modelPermissionGroups={flags.multiUser} onClose={() => setEditor(undefined)}
        onCreated={(failures) => {
          setEditor(undefined);
          data.retry();
          onMutated?.();
          if (failures.length) setResult({ title: t('模型已创建，部分设置未完成', 'Model created with incomplete settings'), data: undefined, failures });
          else toast.show(t('已创建。', 'Created.'));
        }} />
      : <AdminResourceForm key={editor.path} {...editor} row={editingModel ?? editor.row} session={session}
      modelPermissionGroups={flags.multiUser} onClose={() => setEditor(undefined)}
      onModelPartiallySaved={() => { data.retry(); onMutated?.(); }}
      additionalSections={editingModel && editingModelSources ? [
        { id: 'sources', title: t(`上游来源（${editingModel.sourceCount ?? 0}）`, `Upstream sources (${editingModel.sourceCount ?? 0})`),
          action: <AdminAction label={t('管理', 'Manage')} outline onPress={() => setManagingModelSources(true)} />,
          content: <AdminModelSourceSummary key={sourceRevision} session={session} path={editingModelSources} /> },
        { id: 'metadata', title: t('元数据', 'Metadata'),
          content: <AdminModelMetadata row={editingModel} locale={session.user.locale} /> },
      ] : undefined}
      onSaved={(payload) => {
        setEditor(undefined);
        data.retry();
        onMutated?.();
        const primaryForm = editor.form === resource.create || editor.form === resource.edit;
        if (primaryForm && (llmList || users || resource.path === '/admin/llm/models/:parent/sources')) {
          toast.show(editor.existing ? t('已保存。', 'Saved.') : t('已创建。', 'Created.'));
        } else {
          setResult({ title: editor.title, data: payload });
        }
      }} />)}
    {managingModelSources && sourceResource && Boolean(editingModelID) && <AdminEditorOverlay title={t('管理模型来源', 'Manage model sources')}
      width={760} onClose={() => setManagingModelSources(false)}>
      <ResourcePane session={session} resource={sourceResource} parent={String(editingModelID)} hideHeading
        onMutated={() => { setSourceRevision((revision) => revision + 1); data.retry(); onMutated?.(); }} />
    </AdminEditorOverlay>}
    {result && <SettingDialog title={result.title} onClose={() => setResult(undefined)}>
      {result.failures?.length ? result.failures.map((failure, index) => <SettingNote key={index} error>{failure}</SettingNote>)
        : isRow(result.data) && Object.keys(result.data).some(canShowField)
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
  </View>;
}

function ResourceFilters({ session, resource, params, onApply, onChange, circuitEnabled }: {
  session: SessionHost; resource: Resource; params: Record<string, string>;
  onApply: (value: Record<string, string>) => void;
  onChange?: (key: string, value: string) => void;
  circuitEnabled?: boolean;
}) {
  const t = useSettingsText();
  const flags = useMobileCapabilities(session);
  const [draft, setDraft] = useState(params);
  const statistics = resource.path === usageStatisticsFilters.path;
  return <>
    {resource.filters?.filter((field) => flags.multiUser || !['user_id', 'permission_group_id', 'actor_user_id'].includes(field.key))
      .filter((field) => flags.identityProviders || field.key !== 'identity_provider').map((field) => {
      const value = draft[field.key] ?? resource.defaults?.[field.key] ?? '';
      const title = t(...field.label);
      const update = (next: string) => {
        onChange?.(field.key, next);
        setDraft((previous) => ({
          ...previous, [field.key]: next,
          ...(statistics && field.key === 'user_id' && next ? { permission_group_id: '' } : {}),
          ...(statistics && field.key === 'permission_group_id' && next ? { user_id: '' } : {}),
        }));
      };
      if (field.relation) return <RelationInput key={field.key} session={session} label={title} relation={field.relation}
        draft={draft} value={value} onChange={(value) => update(String(value ?? ''))} />;
      if (field.choices) {
        const choices = [
          ...(!resource.defaults?.[field.key] ? [{ value: '', label: t('全部', 'All') }] : []),
          ...field.choices.map(([value, label]) => ({ value, label: t(...label) })),
          ...(circuitEnabled && field.key === 'status' ? [{ value: 'circuit', label: t('熔断中', 'Circuit open') }] : []),
        ];
        if (onChange) return <SettingsField key={field.key} label={title} compact>
          <AdminPopoverAction label={choices.find((choice) => choice.value === value)?.label ?? value} accessibilityLabel={title}
            icon={ChevronDown} variant="select" outline>
            {(close) => <AdminOptionList value={value} options={choices} onChange={(next) => { close(); update(next); }} />}
          </AdminPopoverAction>
        </SettingsField>;
        return <SettingPicker key={field.key} label={title} value={value} onChange={update} options={choices} />;
      }
      return <SettingInput key={field.key} label={title} value={value} onChangeText={update}
        autoCapitalize="none" autoCorrect={false} placeholder={/^(?:from|to|created_from|created_to|start_date|end_date)$/.test(field.key) ? 'YYYY-MM-DD' : undefined} />;
    })}
    {!onChange && <SettingActions>
      <SettingButton label={t('应用筛选', 'Apply filters')} primary onPress={() => onApply(draft)} />
      <SettingButton label={t('重置筛选', 'Reset filters')} onPress={() => onApply(resource.search ? { [resource.search]: params[resource.search] ?? '' } : {})} />
    </SettingActions>}
  </>;
}

function ResourceTabs({ session, resources }: { session: SessionHost; resources: readonly Resource[] }) {
  const t = useSettingsText();
  const [selected, setSelected] = useState(resources[0].path);
  const resource = resources.find((entry) => entry.path === selected) ?? resources[0];
  return <View style={styles.section}>
    <AdminTabs options={resources.map((entry) => ({ value: entry.path, label: t(...entry.label) }))}
      value={selected} onChange={setSelected} variant="segmented" />
    <ResourcePane key={resource.path} session={session} resource={resource} hideHeading />
  </View>;
}

async function loadMCPPrices(session: SessionHost, path: string, signal: AbortSignal) {
  const servers = responseRows(await adminRequest(session, path, 'GET', undefined, signal));
  const tools = await Promise.all(servers.map(async (server) => {
    const id = encodeURIComponent(String(server.id));
    const rows = responseRows(await adminRequest(session, `/admin/mcp/servers/${id}/tools`, 'GET', undefined, signal));
    return rows.map((row) => ({ ...row, serverName: server.name, serverID: server.id }));
  }));
  return tools.flat();
}

const embeddingBuckets = [
  ['ready', '就绪', 'Ready'], ['pending', '待处理', 'Pending'], ['failed', '失败', 'Failed'],
  ['stale', '需要更新', 'Stale'], ['empty', '无文本', 'No text'], ['unsupported', '不支持', 'Unsupported'],
] as const;

function EmbeddingSummary({ status, onOpen }: { status: AdminRow; onOpen: (bucket: string) => void }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const [width, setWidth] = useState(0);
  return <View style={[styles.embedding, { backgroundColor: `${colors.bubble}48` }]}
    onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
    <Text numberOfLines={1} style={{ color: colors.subtle, fontSize: 10 }}>
      {String(status.modelSignature || t('未记录模型签名', 'No model signature'))}
    </Text>
    <View style={styles.embeddingCells}>
      {embeddingBuckets.map(([bucket, zh, en]) => {
        const value = Number(status[`${bucket}Count`] ?? 0);
        const label = t(zh, en);
        return <Pressable key={bucket} accessibilityRole="button" accessibilityLabel={`${label} · ${value}`}
          onPress={() => onOpen(bucket)} style={({ pressed }) => [
            styles.embeddingCell, { width: width >= 590 ? '15.5%' : '31.5%', borderColor: colors.border,
              backgroundColor: pressed ? colors.accentSurface : colors.background },
          ]}>
          <Text numberOfLines={1} style={{ color: colors.subtle, fontSize: 11 }}>{label}</Text>
          <Text style={{ color: bucket === 'failed' && value ? colors.danger : colors.foreground, fontSize: 14, fontWeight: '600' }}>{value}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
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

function ResourceDetails({ resource, row }: { resource: Resource; row: AdminRow }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const groups = logDetailGroups(resource.path)?.filter((group) =>
    group.fields.some((field) => row[field] != null && row[field] !== '' && canShowField(field)));
  if (!groups?.length) return <Details row={row} fields={resource.details} />;
  return <>{groups.map(({ label, fields }) => <View key={label[1]} style={styles.detailBlock}>
    <Text accessibilityRole="header" style={[styles.detailTitle, { color: colors.foreground }]}>{t(...label)}</Text>
    <View style={[styles.detailCard, { borderColor: colors.border, backgroundColor: `${colors.bubble}50` }]}>
      <Details row={row} fields={fields} />
    </View>
  </View>)}</>;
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
  section: { gap: 12, minWidth: 0 },
  pageControls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  accountCell: { flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 0 },
  accountNameLink: { flex: 1, minWidth: 0 },
  accountName: { fontSize: 12, lineHeight: 18, fontWeight: '500' },
  details: { gap: 6, paddingStart: 10 },
  detail: { gap: 4, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  detailBlock: { gap: 6 },
  detailTitle: { fontSize: 12, lineHeight: 17, fontWeight: '600', paddingHorizontal: 4 },
  detailCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingHorizontal: 10 },
  embedding: { borderRadius: 6, gap: 10, padding: 10 },
  embeddingCells: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 6 },
  embeddingCell: { minHeight: 52, justifyContent: 'center', gap: 3, paddingHorizontal: 8, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth },
  inlineNumber: { height: 24, width: '100%', minHeight: 24, paddingHorizontal: 6, paddingVertical: 0, textAlign: 'right', fontSize: 12 },
});
