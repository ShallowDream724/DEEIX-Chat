import type {
  CreatePersonalProviderRequest, PersonalProviderAccessResponse, PersonalProviderAvailableModelResponse, PersonalProviderListResponse,
  PersonalProviderModelsResponse, PersonalProviderResponse, UpdatePersonalProviderRequest,
} from '@deeix/api-contract';
import {
  findModelProviderPreset, formatProviderImportLink, maskProviderApiKey, MAX_PROVIDER_IMPORT_ENTRIES,
  modelProtocolChoiceGroups, modelProtocolLabel, modelSelectionPayload, parseProviderImportLink, PROVIDER_IMPORT_PROTOCOLS,
  resolveModelProviderIcon, type ProviderImportLink,
} from '@deeix/core';
import * as Clipboard from 'expo-clipboard';
import { Ban, Check, ChevronRight, CirclePlay, ClipboardPaste, Copy, Ellipsis, Link2, Minus, PencilLine, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest, useNativePersonalProviderAccess, useSettingsResource } from './api';
import {
  ActionState, confirmSetting, ResourceState, SettingDialog, SettingNote, useSettingAction, useSettingsText, useSettingsToast,
} from './controls';
import { useSettingsMessages } from './messages';
import { ProviderNameField } from './ProviderNameField';
import { SettingsModelIcon } from './SettingsModelIcon';
import { SettingsTable } from './SettingsTable';
import { SettingsButton, SettingsDropdown, SettingsField, SettingsSection, SettingsSelect, SettingsTextInput, colorOpacity } from './settings-layout';

const PATH = '/me/model-providers';
const MODEL_LIMIT = 200;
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

function SelectionMark({ checked }: { checked: boolean | 'mixed' }) {
  const { colors, input, primaryForeground } = useMobileTheme();
  return <View style={[styles.checkbox, { borderColor: checked ? colors.accent : input, backgroundColor: checked ? colors.accent : colors.background }]}>
    {checked === 'mixed' ? <Minus size={11} color={primaryForeground} /> : checked ? <Check size={11} color={primaryForeground} /> : null}
  </View>;
}

function ProviderEditor({ session, access, provider, initial, onSaved, close }: {
  session: SessionHost; access: PersonalProviderAccessResponse; provider?: Provider; initial?: ProviderImportLink;
  onSaved: () => void; close: () => void;
}) {
  const t = useSettingsText();
  const text = useSettingsMessages();
  const toast = useSettingsToast();
  const { colors, input } = useMobileTheme();
  const { height } = useWindowDimensions();
  const [draft, setDraft] = useState(() => ({
    name: provider?.name ?? initial?.name ?? '', baseURL: provider?.baseURL ?? initial?.baseURL ?? '',
    apiKey: initial?.apiKey ?? '', icon: provider?.icon ?? '', protocol: provider?.protocol ?? initial?.protocol ?? '',
  }));
  const [models, setModels] = useState<Model[] | undefined>(() => provider ? modelsFor(provider) : undefined);
  const [selected, setSelected] = useState(() => new Map(provider ? modelsFor(provider).map((model) => [model.name, model.suggestedProtocols]) : []));
  const [query, setQuery] = useState('');
  const [take, setTake] = useState(30);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [previousSelection, setPreviousSelection] = useState<Map<string, string[]>>();
  const [catalogLoaded, setCatalogLoaded] = useState(false);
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
      setCatalogLoaded(false);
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
    setCatalogLoaded(true);
  });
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
    toast.show(provider ? text.modelsPage.toasts.saved : text.modelsPage.toasts.added);
    onSaved();
  });
  const messages = text.modelsPage;
  const dialog = provider ? messages.editDialog : messages.dialog;
  const filter = query.trim().toLowerCase();
  const visible = (models ?? []).filter((model) => (!selectedOnly || selected.has(model.name)) && model.name.toLowerCase().includes(filter));
  if (previousSelection) visible.sort((left, right) => Number(previousSelection.has(right.name)) - Number(previousSelection.has(left.name)));
  const visibleSelection = visible.filter((model) => selected.has(model.name)).length;
  const allListed = visible.length > 0 && visibleSelection === visible.length;
  const toggleListed = () => setSelected((current) => {
    const next = new Map(current);
    for (const model of visible) {
      if (allListed) next.delete(model.name);
      else if (!next.has(model.name) && next.size < MODEL_LIMIT) next.set(model.name, model.suggestedProtocols);
    }
    return next;
  });
  const title = provider ? messages.editDialog.title : initial ? messages.dialog.importTitle : messages.dialog.title;
  const choose = () => {
    setPreviousSelection(selected);
    setSelectedOnly(false);
    setQuery('');
    setTake(30);
    if (!catalogLoaded) findModels();
  };
  const cancelSelection = () => {
    if (action.busy || !previousSelection) return;
    setSelected(previousSelection);
    setPreviousSelection(undefined);
  };
  const keyLabel = provider ? messages.editDialog.rotateKey : messages.dialog.apiKey;
  const picker = messages.selectDialog;
  const footer = <View style={styles.footer}>
    <SettingsButton label={t('取消', 'Cancel')} variant="ghost" onPress={previousSelection ? cancelSelection : close} disabled={action.busy} />
    {previousSelection ? <SettingsButton label={t('确认', 'Confirm')} variant="primary" onPress={() => setPreviousSelection(undefined)} disabled={action.busy || !selected.size} />
      : <SettingsButton label={t('保存', 'Save')} variant="primary" disabled={action.busy || !models || !selected.size || !allowed} onPress={save} />}
  </View>;
  return <SettingDialog workspace title={previousSelection ? picker.title : title} maxWidth={previousSelection ? 680 : 480}
    description={previousSelection ? picker.description : !provider ? messages.dialog.description : undefined}
    onClose={previousSelection ? cancelSelection : () => { if (!action.busy) close(); }} footer={footer}>
    {previousSelection ? <>
      <View style={styles.modelToolbar}>
        <SettingsButton label={picker.all + ' ' + (models?.length ?? 0)} small variant={selectedOnly ? 'ghost' : 'secondary'} onPress={() => setSelectedOnly(false)} />
        <SettingsButton label={picker.selected + ' ' + selected.size} small variant={selectedOnly ? 'secondary' : 'ghost'} onPress={() => setSelectedOnly(true)} />
        <View style={styles.spacer} />
        <SettingsButton label={t('清除选择', 'Clear selection')} icon={X} iconOnly small variant="ghost" disabled={action.busy || !selected.size} onPress={() => setSelected(new Map())} />
        <SettingsButton label={picker.refresh} icon={RefreshCw} iconOnly small variant="ghost" onPress={findModels} disabled={action.busy || !canProbe} />
      </View>
      <View>
        <SettingsTextInput accessibilityLabel={picker.search} placeholder={picker.search} value={query} style={styles.modelSearchInput}
          onChangeText={(value) => { setQuery(value); setTake(30); }} autoCorrect={false} autoCapitalize="none" />
        <View style={styles.modelSearchIcon} pointerEvents="none"><Search size={14} strokeWidth={1.5} color={colors.muted} /></View>
      </View>
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: Math.max(120, Math.min(height * .42, 384)) }}>
        <SettingsTable empty={selectedOnly && !filter ? picker.emptySelected : picker.empty} loading={action.busy} loadingLabel={picker.loading} actionWidth={0} rowHeight={36}
          columns={[
            { title: picker.column, width: 96, grow: true, header: <Pressable accessibilityRole="checkbox" accessibilityLabel={picker.selectVisible}
              accessibilityState={{ checked: allListed || (visibleSelection > 0 ? 'mixed' : false) }}
              disabled={action.busy || !visible.length || !allListed && selected.size >= MODEL_LIMIT} onPress={toggleListed} style={styles.modelCheck}>
              <SelectionMark checked={allListed || (visibleSelection > 0 ? 'mixed' : false)} />
              <Text style={[styles.providerMeta, { color: colors.muted }]}>{picker.column}</Text>
            </Pressable> },
            { title: picker.protocolColumn, width: 126 },
          ]}
          rows={action.busy ? [] : visible.slice(0, take).map((model) => {
            const protocols = selected.get(model.name);
            const displayProtocols = protocols ?? model.suggestedProtocols;
            const choice = displayProtocols.join('+');
            const options = choices.some((option) => option.value === choice) ? choices :
              [...choices, { value: choice, label: modelProtocolLabel(displayProtocols) }];
            const disabled = !protocols && selected.size >= MODEL_LIMIT;
            return {
              id: model.name, selected: Boolean(protocols),
              cells: [
                <Pressable accessibilityRole="checkbox" accessibilityLabel={model.name} accessibilityState={{ checked: Boolean(protocols), disabled }}
                  style={styles.modelCheck} disabled={disabled} onPress={() => select(model, protocols ? undefined : model.suggestedProtocols)}>
                  <SelectionMark checked={Boolean(protocols)} />
                  <Text numberOfLines={1} style={[styles.providerMeta, styles.mono, { color: protocols ? colors.foreground : colors.muted }]}>{model.name}</Text>
                </Pressable>,
                choices.length > 0 ? <SettingsSelect label={picker.protocolFor.replace('{model}', model.name)} value={choice} options={options} minMenuWidth={238} popoverAlign="end"
                  disabled={disabled} onChange={(value) => select(model, value.split('+'))} /> :
                  <Text numberOfLines={1} style={[styles.providerMeta, { color: colors.muted }]}>{modelProtocolLabel(displayProtocols)}</Text>,
              ],
            };
          })} />
        {visible.length > take && !action.busy && <SettingsButton label={t('显示更多模型', 'Show more models')} small variant="ghost" onPress={() => setTake(take + 30)} />}
      </ScrollView>
      {action.error && <SettingNote error>{action.error}</SettingNote>}
    </> : <>
      <SettingsField label={dialog.name} compact>
        <ProviderNameField label={dialog.name} name={draft.name} placeholder={preset?.name || messages.dialog.namePlaceholder}
          icon={draft.icon} automaticIcon={preset?.icon} origin={session.origin} disabled={action.busy}
          onNameChange={(value) => change('name', value)} onIconChange={(value) => change('icon', value)} />
      </SettingsField>
      <SettingsField label={dialog.baseURL} compact>
        <SettingsTextInput accessibilityLabel={dialog.baseURL} value={draft.baseURL} onChangeText={(value) => change('baseURL', value)}
          editable={!provider && !initial && !action.busy} autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={512} placeholder="https://api.example.com/v1" />
        <Text style={[styles.footnote, { color: colors.muted }]}>{provider ? messages.editDialog.endpointLocked : messages.dialog.baseURLHint}</Text>
      </SettingsField>
      {!provider && <SettingsField label={t('目录协议', 'Catalog protocol')} compact>
        <SettingsSelect label={t('目录协议', 'Catalog protocol')} value={protocol} onChange={(value) => change('protocol', value)}
          options={serverProtocols.map((value) => ({ value, label: modelProtocolLabel([value]) }))} disabled={action.busy} />
      </SettingsField>}
      <SettingsField label={keyLabel} compact>
        <SettingsTextInput accessibilityLabel={keyLabel} value={initial ? maskProviderApiKey(initial.apiKey) : draft.apiKey} onChangeText={(value) => change('apiKey', value)}
          placeholder={provider?.keyHint || (provider ? messages.editDialog.rotateKeyPlaceholder : messages.dialog.apiKeyPlaceholder)}
          editable={!initial && !action.busy} autoComplete="off" autoCapitalize="none" autoCorrect={false} secureTextEntry={!initial} maxLength={512} />
      </SettingsField>
      <SettingsField label={dialog.models} compact>
        <Pressable accessibilityRole="button" accessibilityLabel={picker.title} disabled={action.busy || !canProbe} onPress={choose}
          style={[styles.modelTrigger, { borderColor: colorOpacity(input, .4), opacity: action.busy || !canProbe ? .5 : 1 }]}>
          <View style={styles.modelChips}>
            {selected.size > 0 ? [...selected.keys()].slice(0, 2).map((name) => <Text key={name} numberOfLines={1}
              style={[styles.modelChip, styles.mono, { color: colors.foreground, backgroundColor: colors.bubble }]}>{name}</Text>)
              : <Text numberOfLines={1} style={[styles.modelSummary, { color: colors.muted }]}>{picker.placeholder}</Text>}
            {selected.size > 2 && <Text style={[styles.modelChip, { color: colors.muted, backgroundColor: colors.bubble }]}>+{selected.size - 2}</Text>}
          </View>
          <ChevronRight size={14} color={colors.muted} />
        </Pressable>
      </SettingsField>
      {action.error && <SettingNote error>{action.error}</SettingNote>}
    </>}
  </SettingDialog>;
}

function ImportDialog({ session, access, remaining, initial, close, onImport }: {
  session: SessionHost; access: PersonalProviderAccessResponse; remaining: number; initial: string; close: () => void; onImport: (data: ProviderImportLink[]) => void;
}) {
  const t = useSettingsText();
  const text = useSettingsMessages().modelsPage.importLink;
  const { colors } = useMobileTheme();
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
  }, text.copied);
  return <SettingDialog workspace title={text.title} maxWidth={520} onClose={close}
    footer={<View style={styles.footer}>
      <SettingsButton label={t('关闭', 'Close')} variant="ghost" onPress={close} />
      {mode === 'create' ? <SettingsButton label={text.copyLink} icon={Copy} variant="primary" onPress={make} disabled={action.busy} />
        : entries.length > 0 && <SettingsButton label={t('配置选中的服务', 'Configure selected providers')} variant="primary" disabled={!selected.size}
          onPress={() => onImport(entries.filter((_, index) => selected.has(index)))} />}
    </View>}>
    <View style={styles.modelToolbar}>
      <SettingsButton label={t('导入', 'Import')} small variant={mode === 'import' ? 'secondary' : 'ghost'} onPress={() => setMode('import')} />
      <SettingsButton label={t('生成链接', 'Generate link')} small variant={mode === 'create' ? 'secondary' : 'ghost'} onPress={() => setMode('create')} />
    </View>
    {mode === 'import' ? <>
      <SettingsField label={text.link} compact>
        <View style={styles.inlineField}>
          <View style={styles.spacer}><SettingsTextInput accessibilityLabel={text.link} value={raw} onChangeText={setRaw}
            secureTextEntry autoComplete="off" autoCapitalize="none" autoCorrect={false} /></View>
          <SettingsButton label={t('从剪贴板读取', 'Read from clipboard')} icon={ClipboardPaste} iconOnly variant="ghost" disabled={action.busy}
            onPress={() => void action.run(async () => load(await Clipboard.getStringAsync()))} />
          <SettingsButton label={t('读取链接', 'Read link')} disabled={!raw.trim() || action.busy} onPress={() => void action.run(async () => load(raw))} />
        </View>
      </SettingsField>
      {entries.length > 0 && <View style={[styles.importList, { borderColor: colors.border }]}>
        {entries.map((item, index) => {
          const checked = selected.has(index);
          const disabled = !checked && (selected.size >= remaining || !!item.protocol && !(access.protocols ?? []).includes(item.protocol));
          const name = item.name || item.host;
          return <Pressable key={index} accessibilityRole="checkbox" accessibilityLabel={`${name}, ${item.baseURL}`} accessibilityState={{ checked, disabled }}
            style={({ pressed }) => [styles.importRow, { borderColor: colors.border, opacity: disabled ? .5 : 1 },
              (checked || pressed) && { backgroundColor: colorOpacity(colors.bubble, .5) }]}
            disabled={disabled} onPress={() => setSelected((current) => {
              const next = new Set(current);
              if (next.has(index)) next.delete(index);
              else if (next.size < remaining) next.add(index);
              return next;
            })}>
            <SettingsModelIcon origin={session.origin} icon={resolveModelProviderIcon(undefined, item.baseURL)} />
            <View style={styles.importCopy}>
              <Text style={[styles.providerTitle, { color: colors.foreground }]}>{name}</Text>
              <Text style={[styles.providerMeta, styles.mono, { color: colors.muted }]}>{item.baseURL}</Text>
              <Text style={[styles.providerMeta, { color: colors.muted }]}>
                {[item.protocol ? modelProtocolLabel([item.protocol]) : '', maskProviderApiKey(item.apiKey)].filter(Boolean).join(' · ')}
              </Text>
            </View>
            <SelectionMark checked={checked} />
          </Pressable>;
        })}
      </View>}
    </> : <>
      <SettingNote>{t('导入链接将包含填写的 API Key。留空会生成占位符。', 'Any key you enter is included in the import link. Blank fields use placeholders.')}</SettingNote>
      {drafts.map((draft, index) => {
        const name = text.entryTitle.replace('{index}', String(index + 1));
        const param = (label: string) => <Text style={[styles.providerMeta, { color: colors.foreground }]}>{label}</Text>;
        return <View key={draft.id} style={styles.importEntry}>
          {drafts.length > 1 && <View style={styles.importEntryHeader}>
            <Text accessibilityRole="header" style={[styles.providerTitle, { color: colors.foreground }]}>{name}</Text>
            <SettingsButton label={text.removeEntry.replace('{title}', name)} small icon={Trash2} iconOnly variant="ghost"
              onPress={() => setDrafts((current) => current.filter((item) => item.id !== draft.id))} />
          </View>}
          <SettingsTable empty="" actionWidth={0} rowHeight={40} columns={[
            { title: text.columns.name, width: 92 }, { title: text.columns.value, width: 132, grow: true },
          ]} rows={[
            { id: 'url', cells: [param(text.parameters.url), <SettingsTextInput accessibilityLabel={text.parameters.url} value={draft.baseURL}
              onChangeText={(value) => updateDraft(draft.id, 'baseURL', value)} autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={512} />] },
            { id: 'key', cells: [param(text.parameters.key), <SettingsTextInput accessibilityLabel={text.parameters.key} value={draft.apiKey}
              onChangeText={(value) => updateDraft(draft.id, 'apiKey', value)} secureTextEntry autoCapitalize="none" autoComplete="off" maxLength={512} />] },
            { id: 'protocol', cells: [param(text.parameters.protocol), <SettingsSelect label={text.parameters.protocol} value={draft.protocol}
              options={[{ value: '', label: text.protocolAuto }, ...PROVIDER_IMPORT_PROTOCOLS.map((value) => ({ value, label: modelProtocolLabel([value]) }))]}
              minMenuWidth={238} popoverAlign="end" onChange={(value) => updateDraft(draft.id, 'protocol', value)} />] },
            { id: 'name', cells: [param(text.parameters.name), <SettingsTextInput accessibilityLabel={text.parameters.name} value={draft.name}
              onChangeText={(value) => updateDraft(draft.id, 'name', value)} maxLength={64} />] },
          ]} />
        </View>;
      })}
      <View style={styles.modelToolbar}>
        <SettingsButton label={text.addEntry} icon={Plus} small variant="ghost" disabled={drafts.length >= MAX_PROVIDER_IMPORT_ENTRIES || action.busy}
          onPress={() => {
            setDrafts((current) => [...current, { id: entryID, baseURL: '', apiKey: '', protocol: '', name: '' }]);
            setEntryID((current) => current + 1);
          }} />
      </View>
    </>}
    <ActionState state={action} />
  </SettingDialog>;
}

export function ModelSettings({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const text = useSettingsMessages().modelsPage;
  const { colors } = useMobileTheme();
  const toast = useSettingsToast();
  const access = useNativePersonalProviderAccess(session);
  const list = useSettingsResource(useCallback((signal: AbortSignal) => settingRequest<PersonalProviderListResponse>(session, PATH, 'GET', undefined, signal), [session]), access.enabled);
  const action = useSettingAction();
  const [editor, setEditor] = useState<Provider | true>();
  const [importing, setImporting] = useState(false);
  const [queue, setQueue] = useState<ProviderImportLink[]>([]);
  const [initialLink, setInitialLink] = useState('');
  const [details, setDetails] = useState<{ title: string; value: string } | { title: string; models: Model[] }>();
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
  const labels = { cancel: t('取消', 'Cancel'), confirm: text.actions.delete };
  const next = () => { setQueue((items) => items.slice(1)); setEditor(undefined); };
  const saved = () => { next(); list.retry(); };
  return <>
    <SettingsSection title={text.title} actions={<>
      <SettingsButton label={text.importLink.open} icon={Link2} small variant="ghost" disabled={action.busy} onPress={() => setImporting(true)} />
      <SettingsButton label={text.add} icon={Plus} small variant="primary" disabled={!list.value || remaining === 0 || action.busy} onPress={() => setEditor(true)} />
    </>}>
      {list.error && <ResourceState error={list.error} retry={list.retry} />}
      <SettingsTable actionWidth={44} rowHeight={38} empty={text.empty} loading={!list.value && !list.error} columns={[
        { title: text.columns.name, width: 148 }, { title: text.columns.baseURL, width: 138, grow: true },
        { title: text.columns.models, width: 56, center: true }, { title: text.columns.status, width: 106 },
      ]} rows={providers.map((provider) => {
        const suspended = provider.status === 'suspended';
        const enabled = provider.status === 'active';
        const models = modelsFor(provider);
        const path = PATH + '/' + encodeURIComponent(provider.id);
        const name = provider.name || provider.host;
        const status = suspended ? text.status.suspended : !enabled ? text.status.disabled : provider.lastError ? text.status.error : text.status.active;
        const providerInfo = [suspended ? text.suspendedHint : status, provider.keyHint, provider.lastError, provider.lastCheckedAt
          ? t('最近检测', 'Last checked') + ' ' + new Date(provider.lastCheckedAt).toLocaleString(session.user.locale || undefined) : ''].filter(Boolean).join('\n');
        return {
          id: provider.id, muted: !enabled,
          cells: [
            <View style={styles.providerName}>
              <SettingsModelIcon origin={session.origin} icon={resolveModelProviderIcon(provider.icon, provider.baseURL)} />
              <Text numberOfLines={1} style={[styles.providerTitle, { color: colors.foreground }]}>{name}</Text>
            </View>,
            <Text numberOfLines={1} style={[styles.providerMeta, styles.mono, { color: colors.muted }]}>{provider.baseURL}</Text>,
            <Pressable accessibilityRole="button" accessibilityLabel={name + ' ' + text.columns.models} disabled={!models.length} hitSlop={8}
              onPress={() => setDetails({ title: name, models })}>
              <Text style={[styles.providerMeta, { color: colors.muted, fontVariant: ['tabular-nums'] }]}>{models.length}</Text>
            </Pressable>,
            <Pressable accessibilityRole="button" accessibilityLabel={status} hitSlop={6}
              onPress={() => setDetails({ title: name, value: providerInfo })}>
              <Text numberOfLines={1} style={[styles.status, { backgroundColor: colorOpacity(colors.bubble, .65),
                color: suspended || provider.lastError ? colors.danger : enabled ? colors.foreground : colors.muted }]}>{status}</Text>
            </Pressable>,
          ],
          action: <SettingsDropdown label={text.actions.more} icon={Ellipsis} iconOnly disabled={action.busy} options={[
            { label: text.actions.edit, icon: PencilLine, disabled: suspended, action: () => setEditor(provider) },
            { label: text.actions.check, icon: RefreshCw, disabled: suspended, action: () => void action.run(async () => {
              try {
                const response = await settingRequest<PersonalProviderModelsResponse>(session, path + '/models');
                const count = response.models?.length ?? 0;
                toast.show(t(`连接成功 · ${count} 个模型`, `Connected · ${count} models`));
              } finally { list.retry(); }
            }) },
            { label: enabled ? text.actions.disable : text.actions.enable, icon: enabled ? Ban : CirclePlay, disabled: suspended, action: () => void action.run(async () => {
              await settingRequest(session, path, 'PATCH', { enabled: !enabled });
              list.retry();
              toast.show(enabled ? text.toasts.disabled : text.toasts.enabled);
            }) },
            { label: text.actions.delete, icon: Trash2, danger: true, separatorBefore: true, action: () => confirmSetting(text.deleteDialog.title,
              text.deleteDialog.description.replace('{name}', name), labels, () => void action.run(async () => {
                await settingRequest(session, path, 'DELETE');
                list.retry();
                toast.show(text.toasts.deleted);
              })) },
          ]} />,
        };
      })} />
      <Text style={[styles.footnote, { color: colors.muted }]}>{text.footnote.replace('{max}', String(access.value.maxPerUser))}</Text>
      {action.error && <SettingNote error>{action.error}</SettingNote>}
    </SettingsSection>
    {details && <SettingDialog workspace title={details.title} maxWidth={440} onClose={() => setDetails(undefined)}
      footer={<View style={styles.footer}><SettingsButton label={t('关闭', 'Close')} variant="ghost" onPress={() => setDetails(undefined)} /></View>}>
      {'models' in details ? <ModelProtocolSummary models={details.models} /> : <SettingNote>{details.value}</SettingNote>}
    </SettingDialog>}
    {importing && <ImportDialog session={session} access={access.value} remaining={remaining} initial={initialLink}
      close={() => { setImporting(false); setInitialLink(''); }} onImport={(items) => { setImporting(false); setInitialLink(''); setQueue(items); }} />}
    {(editor || queue.length > 0) && <ProviderEditor key={queue[0]?.host + ':' + queue.length + ':' + (typeof editor === 'object' ? editor.id : '')}
      session={session} access={access.value} provider={typeof editor === 'object' ? editor : undefined} initial={queue[0]} onSaved={saved} close={next} />}
  </>;
}

function ModelProtocolSummary({ models }: { models: Model[] }) {
  const { colors } = useMobileTheme();
  const groups = new Map<string, string[]>();
  for (const model of models) {
    const protocol = modelProtocolLabel(model.suggestedProtocols);
    const names = groups.get(protocol);
    if (names) names.push(model.name);
    else groups.set(protocol, [model.name]);
  }
  return <View style={styles.protocolGroups}>
    {[...groups].map(([protocol, names]) => <View key={protocol} style={styles.protocolGroup}>
      <View style={[styles.protocolHeading, { borderColor: colors.border }]}>
        <Text accessibilityRole="header" style={[styles.providerMeta, { color: colors.muted }]}>{protocol}</Text>
        <Text style={[styles.providerMeta, { color: colors.muted }]}>{names.length}</Text>
      </View>
      {names.map((name) => <Text key={name} selectable style={[styles.providerMeta, styles.mono, { color: colors.foreground }]}>{name}</Text>)}
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  modelToolbar: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  spacer: { flex: 1, minWidth: 0 },
  checkbox: { width: 16, height: 16, borderWidth: 1, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  modelCheck: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32, minWidth: 0 },
  modelSearchInput: { paddingLeft: 30 },
  modelSearchIcon: { position: 'absolute', top: 9, left: 10 },
  modelTrigger: { height: 32, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 6 },
  modelSummary: { flex: 1, fontSize: 12, minWidth: 0 },
  modelChips: { minWidth: 0, flex: 1, flexDirection: 'row', gap: 4, alignItems: 'center' },
  modelChip: { flexShrink: 1, fontSize: 10, lineHeight: 16, paddingHorizontal: 5, borderRadius: 4, overflow: 'hidden' },
  footer: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  providerName: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  providerTitle: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  providerMeta: { fontSize: 11, lineHeight: 16, flexShrink: 1 },
  mono: { fontFamily: 'monospace' },
  status: { alignSelf: 'flex-start', fontSize: 11, lineHeight: 15, borderRadius: 5, overflow: 'hidden', paddingHorizontal: 6, paddingVertical: 2 },
  footnote: { fontSize: 11, lineHeight: 17 },
  inlineField: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  importList: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, overflow: 'hidden' },
  importRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 50, padding: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  importCopy: { flex: 1, minWidth: 0 },
  importEntry: { gap: 4 },
  importEntryHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 24 },
  protocolGroups: { gap: 10 },
  protocolGroup: { gap: 3 },
  protocolHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 3 },
});
