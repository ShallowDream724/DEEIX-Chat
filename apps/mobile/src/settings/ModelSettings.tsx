import type {
  CreatePersonalProviderRequest, PersonalProviderAccessResponse, PersonalProviderAvailableModelResponse, PersonalProviderListResponse,
  PersonalProviderModelsResponse, PersonalProviderResponse, UpdatePersonalProviderRequest,
} from '@deeix/api-contract';
import {
  formatProviderImportLink, maskProviderApiKey, MAX_PROVIDER_IMPORT_ENTRIES, parseProviderImportLink,
  PROVIDER_IMPORT_PROTOCOLS, type ProviderImportLink,
} from '@deeix/core';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useState } from 'react';
import { Linking } from 'react-native';
import { findModelProviderPreset } from '../../../web/entities/model/lib/model-provider-presets';
import { modelProtocolChoiceGroups, modelProtocolLabel, modelSelectionPayload } from '../../../web/features/settings/model/model-protocol-choices';
import { LOBEHUB_ICON_SLUGS } from '../../../web/shared/generated/lobehub-icons';
import type { SessionHost } from '../session/host';
import { settingRequest, useNativePersonalProviderAccess, useSettingsResource } from './api';
import {
  ActionState, confirmSetting, ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingInput, SettingItem,
  SettingNote, SettingPicker, SettingSwitch, useSettingAction, useSettingsText,
} from './controls';

const PATH = '/me/model-providers';
const MODEL_LIMIT = 200;
const icons = LOBEHUB_ICON_SLUGS.split(',').filter((slug) => !/-(?:brand|brand-color|color|text|text-cn)$/.test(slug));
type Model = PersonalProviderAvailableModelResponse;
type Provider = PersonalProviderResponse;

function catalog(items: unknown, fallback: string): Model[] {
  return Array.isArray(items) ? items.flatMap((item: Model | string) => {
    if (typeof item === 'string' && item) return [{ name: item, suggestedProtocols: [fallback] }];
    if (typeof item === 'object' && item?.name) return [{
      name: item.name, suggestedProtocols: item.suggestedProtocols?.length ? item.suggestedProtocols : [fallback],
    }];
    return [];
  }) : [];
}

function modelsFor(provider: Provider): Model[] {
  return catalog((provider.models ?? []).map((model) => typeof model === 'string' ? model :
    { name: model.name, suggestedProtocols: model.protocols }), provider.protocol);
}

function ProviderEditor({ session, access, provider, initial, onSaved, close }: {
  session: SessionHost; access: PersonalProviderAccessResponse; provider?: Provider; initial?: ProviderImportLink;
  onSaved: () => void; close: () => void;
}) {
  const t = useSettingsText();
  const [draft, setDraft] = useState(() => ({
    name: provider?.name ?? initial?.name ?? '', baseURL: provider?.baseURL ?? initial?.baseURL ?? '',
    apiKey: initial?.apiKey ?? '', icon: provider?.icon ?? '', protocol: provider?.protocol ?? initial?.protocol ?? '',
  }));
  const [models, setModels] = useState<Model[] | undefined>(() => provider ? modelsFor(provider) : undefined);
  const [selected, setSelected] = useState(() => new Map(provider ? modelsFor(provider).map((model) => [model.name, model.suggestedProtocols]) : []));
  const [query, setQuery] = useState('');
  const [take, setTake] = useState(30);
  const action = useSettingAction();
  const preset = findModelProviderPreset(draft.baseURL);
  const serverProtocols = access.protocols ?? [];
  const protocol = draft.protocol || (preset && serverProtocols.includes(preset.protocol) ? preset.protocol : '') ||
    (serverProtocols.includes('openai_chat_completions') ? 'openai_chat_completions' : serverProtocols[0] ?? '');
  const allowed = Boolean(provider) || serverProtocols.includes(protocol);
  const endpoint = provider?.baseURL || draft.baseURL.trim();
  const key = draft.apiKey.trim();
  const canProbe = allowed && Boolean(endpoint) && (Boolean(key) || Boolean(provider));
  const modelProtocols = access.modelProtocols ?? [];
  const choices = modelProtocolChoiceGroups(modelProtocols).flatMap((group) => group.choices.map((choice) => ({
    value: choice.value, label: modelProtocolLabel(choice.protocols),
  })));
  const change = (field: keyof typeof draft, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    if (!provider && (field === 'baseURL' || field === 'protocol' || field === 'apiKey')) {
      setModels(undefined);
      setSelected(new Map());
    }
  };
  const path = provider ? PATH + '/' + encodeURIComponent(provider.id) : PATH;
  const findModels = () => void action.run(async () => {
    const data = provider && !key
      ? await settingRequest<PersonalProviderModelsResponse>(session, path + '/models')
      : await settingRequest<PersonalProviderModelsResponse>(session, PATH + '/probe', 'POST', { protocol, baseURL: endpoint, apiKey: key });
    const fetched = catalog(data.models, protocol);
    if (provider) {
      const unique = new Map([...modelsFor(provider), ...fetched].map((model) => [model.name, model]));
      setModels([...unique.values()]);
    } else {
      setModels(fetched);
      setSelected(new Map((fetched.length <= 12 ? fetched : []).map((model) => [model.name, model.suggestedProtocols])));
    }
  }, t('模型目录已更新', 'Model catalog updated'));
  const select = (model: Model, protocols?: string[]) => setSelected((current) => {
    const next = new Map(current);
    if (protocols && (next.has(model.name) || next.size < MODEL_LIMIT)) next.set(model.name, protocols);
    else next.delete(model.name);
    return next;
  });
  const save = () => void action.run(async () => {
    const selection = modelSelectionPayload(models ?? [], selected, modelProtocols);
    if (provider) {
      const name = draft.name.trim();
      const change: Omit<UpdatePersonalProviderRequest, 'models'> & { models?: typeof selection } = {};
      if (name && name !== provider.name) change.name = name;
      if (draft.icon !== provider.icon) change.icon = draft.icon;
      if (key) change.apiKey = key;
      const compare = (items: Model[]) => items.map((item) => [item.name, ...item.suggestedProtocols].join('\u0000')).sort().join('\n');
      const current = [...selected].map(([name, suggestedProtocols]) => ({ name, suggestedProtocols }));
      if (compare(current) !== compare(modelsFor(provider))) change.models = selection;
      if (Object.keys(change).length) await settingRequest(session, path, 'PATCH', change);
    } else {
      const body: Omit<CreatePersonalProviderRequest, 'models'> & { models: typeof selection } = {
        name: draft.name.trim() || preset?.name, icon: draft.icon || undefined, protocol, baseURL: endpoint,
        apiKey: key, source: initial ? 'link' : 'manual', models: selection,
      };
      await settingRequest(session, path, 'POST', body);
    }
    onSaved();
  });
  const visible = (models ?? []).filter((model) => model.name.toLowerCase().includes(query.trim().toLowerCase()));
  const title = provider ? t('编辑服务', 'Edit provider') : initial ? t('导入服务', 'Import provider') : t('添加服务', 'Add provider');
  const automaticIcon = preset?.icon?.startsWith('/') ? '' : preset?.icon;
  return <SettingDialog title={title} onClose={() => { if (!action.busy) close(); }}>
    <SettingInput label={t('服务名称', 'Provider name')} value={draft.name} placeholder={preset?.name} maxLength={64}
      onChangeText={(value) => change('name', value)} editable={!action.busy} />
    <SettingPicker label={t('服务图标', 'Provider icon')} value={draft.icon}
      options={[{ value: '', label: t('自动', 'Automatic') + (automaticIcon ? ` · ${automaticIcon}` : '') }, ...icons.map((value) => ({ value, label: value }))]}
      onChange={(value) => change('icon', value)} disabled={action.busy} search />
    <SettingInput label={t('接口地址', 'Base URL')} value={draft.baseURL} onChangeText={(value) => change('baseURL', value)}
      editable={!provider && !initial && !action.busy} autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={512} placeholder="https://api.example.com/v1" />
    {provider ? <SettingItem title={t('目录协议', 'Catalog protocol')} detail={modelProtocolLabel([provider.protocol])} />
      : <SettingPicker label={t('目录协议', 'Catalog protocol')} value={protocol} onChange={(value) => change('protocol', value)}
          options={serverProtocols.map((value) => ({ value, label: modelProtocolLabel([value]) }))} disabled={action.busy} />}
    {initial ? <SettingItem title="API Key" detail={maskProviderApiKey(initial.apiKey)} /> :
      <SettingInput label="API Key" value={draft.apiKey} onChangeText={(value) => change('apiKey', value)}
        placeholder={provider?.keyHint} editable={!action.busy} autoComplete="off" autoCapitalize="none" autoCorrect={false} secureTextEntry maxLength={512} />}
    <SettingActions>
      <SettingButton label={models ? t('刷新模型目录', 'Refresh catalog') : t('获取模型目录', 'Fetch model catalog')} onPress={findModels} disabled={action.busy || !canProbe} />
    </SettingActions>
    {models && <>
      <SettingInput label={t('搜索模型', 'Search models')} value={query} onChangeText={(value) => { setQuery(value); setTake(30); }} autoCorrect={false} autoCapitalize="none" />
      <SettingActions>
        <SettingButton label={t('选择匹配模型', 'Select matching models')} disabled={action.busy || visible.length === 0 || selected.size >= MODEL_LIMIT}
          onPress={() => setSelected((current) => {
            const available = visible.filter((model) => !current.has(model.name)).slice(0, MODEL_LIMIT - current.size);
            return new Map([...current, ...available.map((model): [string, string[]] => [model.name, model.suggestedProtocols])]);
          })} />
        <SettingButton label={t('清除选择', 'Clear selection')} disabled={action.busy || !selected.size} onPress={() => setSelected(new Map())} />
      </SettingActions>
      <SettingNote>{t(`已选 ${selected.size} 个模型`, `${selected.size} models selected`)}</SettingNote>
      {!visible.length && <SettingNote>{t('没有匹配的模型', 'No matching models')}</SettingNote>}
      {visible.slice(0, take).map((model) => {
        const protocols = selected.get(model.name);
        const choice = protocols?.join('+') ?? '';
        const options = choices.some((option) => option.value === choice) ? choices :
          [...choices, { value: choice, label: modelProtocolLabel(protocols ?? []) }];
        return <SettingGroup key={model.name} title={model.name}>
          <SettingSwitch label={t('使用模型', 'Use model')} value={Boolean(protocols)} disabled={action.busy || !protocols && selected.size >= MODEL_LIMIT}
            onChange={(value) => select(model, value ? model.suggestedProtocols : undefined)} />
          {protocols && choices.length > 0 && <SettingPicker label={t('模型协议', 'Model protocol')} value={choice} options={options}
            disabled={action.busy} onChange={(value) => select(model, value.split('+'))} search />}
        </SettingGroup>;
      })}
      {visible.length > take && <SettingButton label={t('显示更多模型', 'Show more models')} onPress={() => setTake(take + 30)} />}
    </>}
    <ActionState state={action} />
    <SettingActions><SettingButton label={t('保存服务', 'Save provider')} primary
      disabled={action.busy || !models || !selected.size || !allowed} onPress={save} /></SettingActions>
  </SettingDialog>;
}

function ImportDialog({ session, access, remaining, initial, close, onImport }: {
  session: SessionHost; access: PersonalProviderAccessResponse; remaining: number; initial: string; close: () => void; onImport: (data: ProviderImportLink[]) => void;
}) {
  const t = useSettingsText();
  const [mode, setMode] = useState<'import' | 'create'>('import');
  const [raw, setRaw] = useState(initial);
  const [drafts, setDrafts] = useState([{ id: 0, baseURL: '', apiKey: '', protocol: '', name: '' }]);
  const [entryID, setEntryID] = useState(1);
  const [entries, setEntries] = useState<ProviderImportLink[]>([]);
  const [selected, setSelected] = useState(new Set<number>());
  const action = useSettingAction();
  const load = (value: string) => {
    const hash = value.trim().split('#').at(-1) ?? '';
    const result = parseProviderImportLink(hash);
    if (!result.ok) throw new Error(t(`导入链接无效（${result.error}）`, `Invalid import link (${result.error})`));
    const allowed = result.links.map((item, index) => !item.protocol || (access.protocols ?? []).includes(item.protocol) ? index : -1).filter((index) => index >= 0);
    setRaw('');
    setEntries(result.links);
    setSelected(new Set(allowed.slice(0, remaining)));
  };
  const updateDraft = (id: number, field: 'baseURL' | 'apiKey' | 'protocol' | 'name', value: string) => {
    setDrafts((current) => current.map((item) => item.id === id ? { ...item, [field]: value } : item));
  };
  const make = () => void action.run(async () => {
    const values = drafts.map((draft) => ({
      baseURL: draft.baseURL.trim(), apiKey: draft.apiKey.trim(), name: draft.name.trim(),
      protocol: PROVIDER_IMPORT_PROTOCOLS.find((item) => item === draft.protocol) ?? null,
    }));
    await Clipboard.setStringAsync(formatProviderImportLink(session.origin, values));
  }, t('链接已复制', 'Link copied'));
  return <SettingDialog title={t('服务导入链接', 'Provider import links')} onClose={close}>
    <SettingActions>
      <SettingButton label={t('导入', 'Import')} primary={mode === 'import'} onPress={() => setMode('import')} />
      <SettingButton label={t('生成链接', 'Generate link')} primary={mode === 'create'} onPress={() => setMode('create')} />
    </SettingActions>
    {mode === 'import' ? <>
      <SettingInput label={t('导入链接', 'Import link')} value={raw} onChangeText={setRaw} secureTextEntry autoComplete="off" autoCapitalize="none" autoCorrect={false} />
      <SettingActions>
        <SettingButton label={t('读取链接', 'Read link')} disabled={!raw.trim() || action.busy} onPress={() => void action.run(async () => load(raw))} />
        <SettingButton label={t('从剪贴板读取', 'Read from clipboard')} disabled={action.busy} onPress={() => void action.run(async () => load(await Clipboard.getStringAsync()))} />
      </SettingActions>
      {entries.map((item, index) => <SettingSwitch key={index} label={item.name || item.host}
        detail={[item.host, item.protocol ? modelProtocolLabel([item.protocol]) : '', maskProviderApiKey(item.apiKey)].filter(Boolean).join(' · ')}
        value={selected.has(index)} disabled={!selected.has(index) && (selected.size >= remaining || !!item.protocol && !(access.protocols ?? []).includes(item.protocol))}
        onChange={(enabled) => setSelected((current) => {
          const next = new Set(current);
          if (enabled) next.add(index);
          else next.delete(index);
          return next;
        })} />)}
      {entries.length > 0 && <SettingButton primary label={t('配置选中的服务', 'Configure selected providers')} disabled={!selected.size}
        onPress={() => onImport(entries.filter((_, index) => selected.has(index)))} />}
    </> : <>
      <SettingNote>{t('导入链接将包含填写的 API Key。留空会生成占位符。', 'Any key you enter is included in the import link. Blank fields use placeholders.')}</SettingNote>
      {drafts.map((draft) => <SettingGroup key={draft.id} title={draft.name || draft.baseURL || t('服务', 'Provider')}>
        <SettingInput label={t('接口地址', 'Base URL')} value={draft.baseURL}
          onChangeText={(value) => updateDraft(draft.id, 'baseURL', value)} autoCapitalize="none" keyboardType="url" maxLength={512} />
        <SettingInput label="API Key" value={draft.apiKey} onChangeText={(value) => updateDraft(draft.id, 'apiKey', value)}
          secureTextEntry autoCapitalize="none" autoComplete="off" maxLength={512} />
        <SettingInput label={t('服务名称', 'Provider name')} value={draft.name} onChangeText={(value) => updateDraft(draft.id, 'name', value)} maxLength={64} />
        <SettingPicker label={t('目录协议', 'Catalog protocol')} value={draft.protocol}
          options={[{ value: '', label: t('自动', 'Automatic') }, ...PROVIDER_IMPORT_PROTOCOLS.map((value) => ({ value, label: modelProtocolLabel([value]) }))]}
          onChange={(value) => updateDraft(draft.id, 'protocol', value)} />
        {drafts.length > 1 && <SettingActions><SettingButton label={t('移除此服务', 'Remove provider')} danger
          onPress={() => setDrafts((current) => current.filter((item) => item.id !== draft.id))} /></SettingActions>}
      </SettingGroup>)}
      <SettingActions>
        <SettingButton label={t('添加一项服务', 'Add provider')} disabled={drafts.length >= MAX_PROVIDER_IMPORT_ENTRIES || action.busy}
          onPress={() => {
            setDrafts((current) => [...current, { id: entryID, baseURL: '', apiKey: '', protocol: '', name: '' }]);
            setEntryID((current) => current + 1);
          }} />
        <SettingButton primary label={t('复制导入链接', 'Copy import link')} onPress={make} disabled={action.busy} />
      </SettingActions>
    </>}
    <ActionState state={action} />
  </SettingDialog>;
}

export function ModelSettings({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const access = useNativePersonalProviderAccess(session);
  const list = useSettingsResource(useCallback((signal: AbortSignal) => settingRequest<PersonalProviderListResponse>(session, PATH, 'GET', undefined, signal), [session]), access.enabled);
  const action = useSettingAction();
  const [editor, setEditor] = useState<Provider | true>();
  const [importing, setImporting] = useState(false);
  const [queue, setQueue] = useState<ProviderImportLink[]>([]);
  const [initialLink, setInitialLink] = useState('');
  useEffect(() => {
    const read = (url: string | null) => {
      if (url?.startsWith('com.deeix.chat:/import#')) {
        setInitialLink(url.slice(url.indexOf('#') + 1));
        setImporting(true);
      }
    };
    void Linking.getInitialURL().then(read).catch(() => {});
    const subscription = Linking.addEventListener('url', ({ url }) => read(url));
    return () => subscription.remove();
  }, []);
  if (!access.loaded) return <ResourceState retry={() => void access.reload()} />;
  if (!access.enabled || !access.value) return <SettingNote>{t('当前账号未启用自带 API Key。', 'Personal API keys are unavailable for this account.')}</SettingNote>;
  const providers = list.value?.providers ?? [];
  const remaining = Math.max(0, access.value.maxPerUser - providers.length);
  const labels = { cancel: t('取消', 'Cancel'), confirm: t('删除', 'Delete') };
  const next = () => { setQueue((items) => items.slice(1)); setEditor(undefined); };
  const saved = () => { next(); list.retry(); };
  return <>
    <SettingGroup title={t('模型服务', 'Model providers')}>
      <SettingNote>{t(`已添加 ${providers.length} 个服务 · 上限 ${access.value.maxPerUser}`, `${providers.length} providers · Limit ${access.value.maxPerUser}`)}</SettingNote>
      <SettingActions>
        <SettingButton label={t('添加服务', 'Add provider')} primary disabled={!list.value || remaining === 0 || action.busy} onPress={() => setEditor(true)} />
        <SettingButton label={t('导入链接', 'Import links')} disabled={!list.value || action.busy} onPress={() => setImporting(true)} />
      </SettingActions>
      {!list.value ? <ResourceState error={list.error} retry={list.retry} /> : !providers.length && <SettingNote>{t('还没有个人模型服务', 'No personal model providers yet')}</SettingNote>}
      <ActionState state={action} />
    </SettingGroup>
    {providers.map((provider) => {
      const suspended = provider.status === 'suspended';
      const enabled = provider.status === 'active';
      const models = modelsFor(provider);
      return <SettingGroup key={provider.id} title={provider.name || provider.host}>
        <SettingNote>{[provider.host, modelProtocolLabel([provider.protocol]), provider.keyHint].filter(Boolean).join(' · ')}</SettingNote>
        <SettingItem title={t('状态', 'Status')} detail={suspended ? t('已被管理员停用', 'Suspended by an administrator') : enabled ? t('已启用', 'Active') : t('已停用', 'Disabled')} />
        {provider.lastError && <SettingNote error>{provider.lastError}</SettingNote>}
        {provider.lastCheckedAt && <SettingNote>{t('最近检测', 'Last checked')} {new Date(provider.lastCheckedAt).toLocaleString(session.user.locale || undefined)}</SettingNote>}
        <SettingItem title={t('已启用模型', 'Enabled models')} detail={models.map((model) => `${model.name} · ${modelProtocolLabel(model.suggestedProtocols)}`).join('\n')} />
        <SettingActions>
          <SettingButton label={t('编辑', 'Edit')} disabled={action.busy || suspended} onPress={() => setEditor(provider)} />
          <SettingButton label={enabled ? t('停用', 'Disable') : t('启用', 'Enable')} disabled={action.busy || suspended} onPress={() => void action.run(async () => {
            await settingRequest(session, PATH + '/' + encodeURIComponent(provider.id), 'PATCH', { enabled: !enabled });
            list.retry();
          }, t('状态已更新', 'Status updated'))} />
          <SettingButton label={t('删除', 'Delete')} danger disabled={action.busy} onPress={() => confirmSetting(t('删除服务', 'Delete provider'), provider.name || provider.host,
            labels, () => void action.run(async () => { await settingRequest(session, PATH + '/' + encodeURIComponent(provider.id), 'DELETE'); list.retry(); }, t('服务已删除', 'Provider deleted')))} />
        </SettingActions>
      </SettingGroup>;
    })}
    {importing && <ImportDialog session={session} access={access.value} remaining={remaining} initial={initialLink}
      close={() => { setImporting(false); setInitialLink(''); }} onImport={(items) => { setImporting(false); setInitialLink(''); setQueue(items); }} />}
    {(editor || queue.length > 0) && <ProviderEditor key={queue[0]?.host + ':' + queue.length + ':' + (typeof editor === 'object' ? editor.id : '')}
      session={session} access={access.value} provider={typeof editor === 'object' ? editor : undefined} initial={queue[0]} onSaved={saved} close={next} />}
  </>;
}
