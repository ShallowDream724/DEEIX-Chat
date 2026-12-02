import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Check, ChevronDown, ChevronRight, ChevronUp } from 'lucide-react-native';
import { readData, type SessionHost } from '../session/host';
import { useSettingsResource } from '../settings/api';
import {
  ActionState, confirmSetting, ResourceState, SettingActions, SettingButton, SettingDialog, SettingInput,
  SettingItem, SettingNote, SettingPicker, SettingSwitch, useSettingAction, useSettingsText,
} from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { colorOpacity, SettingsButton, SettingsField, SettingsTextInput } from '../settings/settings-layout';
import { AdminAction } from './AdminPageControls';
import { AdminEditorOverlay, type AdminEditorOverlayHandle } from './AdminEditorOverlay';
import { AdminModelFormField, followVendorGroup, unknownVendor, useAdminModelPresentation } from './AdminModelFormFields';
import { AdminModelPermissionGroups, saveAdminModelPermissionGroups, useAdminModelPermissionGroups } from './AdminModelPermissionGroups';
import { AdminUserAvatar } from './AdminUserAvatar';
import { formPresentation, isModelEditorPath, modelEditorWidth } from './admin-form-presentation';
import { modelPricePath, priceNumericFields } from './admin-model-prices';
import { AdminModelCapabilities, AdminStructuredField, supportsStructuredField } from './AdminStructuredFields';
import {
  type AdminDraft, type DraftValue, buildBody, choiceLabel, createDraft, dateTimeField, fieldChoices,
  asRows, fieldLabel, isRow, longField, parseChoices, redactedHeader, responseRows, secretField, upstreamKeysField, withQuery,
} from './admin-resource-data';
import type { AdminRow, FieldShape, FormSpec, Relation } from './admin-types';

export async function adminRequest(session: SessionHost, path: string, method = 'GET', body?: AdminRow | FormData, signal?: AbortSignal) {
  const response = await session.request(`/api/v1${path}`, {
    method, signal, body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined;
  return path === '/version' && response.ok ? response.json() as Promise<unknown> : readData<unknown>(response);
}

type AdditionalFormSection = { id: string; title: string; content: ReactNode; action?: ReactNode; initiallyOpen?: boolean };
type AdminResourceFormProps = {
  session: SessionHost; form: FormSpec; row: AdminRow; path: string; prefill?: string; title: string;
  existing: boolean; confirm?: boolean; onSubmit?: (body: AdminRow, modelGroupIDs?: number[]) => Promise<unknown>;
  onSaved: (result: unknown) => void; onClose: () => void;
  additionalSections?: readonly AdditionalFormSection[];
  submitLabel?: string;
  onRelationLabel?: (field: string, title?: string) => void;
  modelPermissionGroups?: boolean;
  modelRouteProtocols?: readonly string[];
  onModelPartiallySaved?: () => void;
};

export function AdminResourceForm(props: AdminResourceFormProps) {
  const { session, row, prefill, form, existing, onClose } = props;
  const t = useSettingsText();
  const model = isModelEditorPath(form.path);
  const title = model ? existing ? t('编辑模型', 'Edit model') : t('新建模型', 'Create model') : props.title;
  const load = useCallback((signal: AbortSignal) => prefill ? adminRequest(session, prefill, 'GET', undefined, signal) : Promise.resolve(row),
    [prefill, row, session]);
  const details = useSettingsResource(load, Boolean(prefill));
  const completeRow = prefill ? details.value : row;
  return isRow(completeRow)
    ? <FormFields {...props} title={title} row={completeRow} />
    : <AdminEditorOverlay title={title} onClose={onClose} side={model} width={model ? modelEditorWidth : undefined}>
      <ResourceState error={details.error} retry={details.retry} />
    </AdminEditorOverlay>;
}

function FormFields({ session, form, row, path, existing, confirm, title, onSubmit, onSaved, onClose, additionalSections,
  submitLabel, onRelationLabel, modelPermissionGroups, modelRouteProtocols, onModelPartiallySaved }: AdminResourceFormProps) {
  const t = useSettingsText();
  const { width } = useWindowDimensions();
  const { colors, mutedSurface } = useMobileTheme();
  const model = isModelEditorPath(form.path);
  const modelID = model && existing && typeof row.id === 'number' ? row.id : undefined;
  const editGroups = model && modelPermissionGroups === true && (!existing || modelID !== undefined);
  const groups = useAdminModelPermissionGroups(session, modelID, editGroups);
  const [original, setOriginal] = useState(() => {
    const initial = createDraft(form, row);
    if (!model) return initial;
    return {
      ...initial,
      vendor: initial.vendor || unknownVendor, status: initial.status || 'active', accessScope: initial.accessScope || 'public',
      cbPolicyMode: initial.cbPolicyMode || 'default', cbFailureThreshold: initial.cbFailureThreshold || '0',
      cbDurationMin: initial.cbDurationMin || '0', cbWindowMin: initial.cbWindowMin || '0',
    };
  });
  const [draft, setDraft] = useState<AdminDraft>(original);
  const [iconUploading, setIconUploading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const presentation = useAdminModelPresentation(session, row, String(draft.vendor ?? ''), model);
  const overlay = useRef<AdminEditorOverlayHandle>(null);
  const state = useSettingAction();
  const priceMode = form.path === modelPricePath ? String(draft.pricingMode || 'token') : undefined;
  const draftChanged = JSON.stringify(draft) !== JSON.stringify(original);
  const busy = state.busy || iconUploading || submitted;
  const canSave = !busy && (model || !existing || draftChanged);

  function save() {
    void state.run(async () => {
      const values = priceMode || model ? { ...draft } : draft;
      if (priceMode) {
        for (const [field, mode] of Object.entries(priceNumericFields)) if (mode !== priceMode) values[field] = '0';
        if (priceMode !== 'token') values.imagePricingJSON = '';
        if (priceMode !== 'tiered') values.tieredPricingJSON = '';
      }
      if (model && !existing && values.displayGroupID === followVendorGroup) values.displayGroupID = '';
      const body = buildBody(form, values, original, existing, t);
      const saveBase = !model || !existing || draftChanged;
      const result = saveBase
        ? onSubmit
          ? await onSubmit(body, model && !existing && editGroups ? groups.groupIDs : undefined)
          : await adminRequest(session, path, form.method, body)
        : undefined;
      if (editGroups && modelID !== undefined && groups.changed) {
        if (saveBase) setOriginal(draft);
        try {
          groups.onSaved(await saveAdminModelPermissionGroups(session, modelID, groups.groupIDs));
        } catch (error) {
          if (saveBase) onModelPartiallySaved?.();
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error((saveBase
            ? t('模型已保存，权限组未保存。', 'The model was saved. Permission groups could not be saved.')
            : t('权限组保存失败。', 'Failed to save permission groups.')) + ' ' + detail);
        }
      }
      if (model && overlay.current) {
        setSubmitted(true);
        overlay.current.close(() => onSaved(result));
      } else onSaved(result);
    });
  }

  const userAvatar = ['/admin/users', '/admin/users/:id'].includes(form.path) && form.fields.some((field) => field.name === 'avatarURL');
  const fields = form.fields.filter((field) => {
    if (form.omit?.includes(field.name) || userAvatar && field.name === 'avatarURL') return false;
    if (!priceMode) return true;
    const fieldMode = priceNumericFields[field.name as keyof typeof priceNumericFields];
    if (fieldMode) return fieldMode === priceMode;
    if (field.name === 'imagePricingJSON' || field.name === 'cacheWritePriceBasis') return priceMode === 'token';
    if (field.name === 'tieredPricingJSON') return priceMode === 'tiered';
    return true;
  }).map((field) => field.name === 'pricingMode' && row.supportsVideoGeneration === false && priceMode !== 'duration'
    ? { ...field, choices: field.choices?.filter((value) => value !== 'duration') } : field);
  const { rows, sections, sheetWidth, dialogWidth } = formPresentation(form.path, fields);
  const [expanded, setExpanded] = useState(() => new Set([
    ...(model ? ['Model capabilities'] : []),
    ...(additionalSections?.filter((section) => section.initiallyOpen).map((section) => section.id) ?? []),
  ]));
  const border = colorOpacity(colors.border, .6);
  const submit = () => confirm ? confirmSetting(title, t('提交本次操作？', 'Submit this action?'), {
    cancel: t('取消', 'Cancel'), confirm: t('确认', 'Confirm'),
  }, save) : save();
  const footer = model ? <>
      <SettingsButton label={t('取消', 'Cancel')} variant="ghost" disabled={busy}
        onPress={() => overlay.current?.close()} />
      <SettingsButton label={busy ? t('保存中…', 'Saving…') : submitLabel ?? t('保存', 'Save')}
        variant="primary" disabled={!canSave} onPress={submit} />
    </> : <>
      <AdminAction label={t('取消', 'Cancel')} outline={Boolean(sections)} disabled={state.busy} onPress={onClose} />
      <AdminAction label={submitLabel ?? (existing || form.path.startsWith('/admin/llm/models') ? t('保存', 'Save')
        : sections ? t('创建', 'Create') : t('提交', 'Submit'))} primary disabled={!canSave}
        onPress={submit} />
  </>;
  function renderRows(rows: readonly FieldShape[][], showAvatar = false) {
    return rows.map((fields, index) => {
      const avatar = showAvatar && userAvatar && index === 0;
      const rowLayout = avatar || fields.length > 1 && width >= 390;
      return <View key={fields[0].name} style={rowLayout ? styles.fieldRow : styles.stackedFields}>
        {avatar && <AdminUserAvatar origin={session.origin} publicID={typeof row.publicID === 'string' ? row.publicID : undefined}
          username={String(draft.username || row.username || '')} displayName={String(draft.displayName ?? '')} disabled={state.busy}
          value={String(draft.avatarURL ?? '')} onChange={(value) => setDraft((previous) => ({ ...previous, avatarURL: value }))} />}
        {fields.map((field) => {
          const onChange = (value: DraftValue, selectedTitle?: string) => {
            if (form.relations?.[field.name]) onRelationLabel?.(field.name, selectedTitle);
            if (field.name === 'upstreamID' && draft.upstreamID !== value) onRelationLabel?.('upstreamModelID', undefined);
            setDraft((previous) => ({
              ...previous, [field.name]: value,
              ...(field.name === 'upstreamID' && previous.upstreamID !== value ? { upstreamModelID: '' } : {}),
              ...(field.name === 'clearAPIKey' && value ? { apiKey: '' } : {}),
              ...(field.name === 'apiKey' && value ? { clearAPIKey: false } : {}),
            }));
          };
          const value = draft[field.name];
          if (model) {
            if (field.name === 'capabilitiesJSON') return <AdminModelCapabilities key={field.name} session={session}
              value={String(value ?? '')} resourceDraft={draft} resourceRow={row} routeProtocols={modelRouteProtocols}
              disabled={busy} onChange={onChange} />;
            return <AdminModelFormField key={field.name} field={field} value={String(value ?? '')} session={session}
              presentation={presentation} disabled={busy} onChange={onChange} onIconUploadingChange={setIconUploading} />;
          }
          return <View key={field.name} style={rowLayout ? styles.fieldColumn : undefined}>
            <FieldInput field={field} value={value} session={session}
              relation={form.relations?.[field.name]} row={row} draft={draft} disabled={state.busy} onChange={onChange} />
          </View>;
        })}
      </View>;
    });
  }

  const visibleSections: { id: string; title: string; content: () => ReactNode; action?: ReactNode }[] = [
    ...(sections ?? []).map(({ label, rows }) => ({
      id: label[1], title: t(...label), content: () => {
        if (model && label[1] === 'Model circuit breaker') return <>
          <Text style={[styles.circuitNote, { color: colors.muted }]}>
            {t('为当前模型的各上游来源配置熔断规则。自动熔断开启后生效；各来源独立统计失败并执行熔断，参数为 0 时继承系统默认值。',
              "Configure circuit-breaker rules for this model's upstream sources. Rules apply when automatic circuit breaking is enabled. Failures and circuit state are tracked independently per source, and 0 inherits the system default.")}
          </Text>
          {renderRows(rows)}
        </>;
        if (model && editGroups && label[1] === 'Other information') return <>
          {renderRows(rows.filter((row) => row[0].name === 'accessScope'))}
          <AdminModelPermissionGroups state={groups} disabled={busy} />
          {renderRows(rows.filter((row) => row[0].name !== 'accessScope'))}
        </>;
        return renderRows(rows);
      },
    })),
    ...(additionalSections ?? []).map(({ id, title, content, action }) => ({ id, title, content: () => content, action })),
  ];
  const content = <>
    {renderRows(rows, true)}
    {!!visibleSections.length && <View style={[styles.sections, { borderColor: border }]}>
      {visibleSections.map(({ id: key, title, content, action }, index) => {
        const visible = expanded.has(key);
        const Chevron = model ? visible ? ChevronUp : ChevronDown : visible ? ChevronDown : ChevronRight;
        return <View key={key} style={index > 0 && [styles.sectionLine, { borderColor: border }]}>
          <View style={styles.sectionHeading}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: visible }} onPress={() => setExpanded((previous) => {
              const next = new Set(previous);
              if (next.has(key)) next.delete(key);
              else next.add(key);
              return next;
            })} style={({ pressed }) => [styles.sectionTrigger, pressed && { backgroundColor: mutedSurface }]}>
              <Text style={[styles.sectionTitle, {
                color: visible ? colors.foreground : model ? colors.muted : colors.subtle,
              }, visible && styles.activeSection]}>
                {title}
              </Text>
              <Chevron size={16} strokeWidth={1.5} color={model ? colors.muted : colors.subtle} />
            </Pressable>
            {visible && action && <View pointerEvents={busy ? 'none' : 'auto'}>{action}</View>}
          </View>
          {visible && <View pointerEvents={busy ? 'none' : 'auto'}
            style={[styles.sectionContent, model && key === 'Other information' && styles.modelOther]}>{content()}</View>}
        </View>;
      })}
    </View>}
    {model ? state.error && <SettingNote error>{state.error}</SettingNote> : <ActionState state={state} />}
  </>;
  return <AdminEditorOverlay ref={overlay} title={title} onClose={onClose} disabled={busy}
    side={Boolean(sheetWidth)} width={sheetWidth ?? dialogWidth} footer={footer}>
    {model ? <View style={styles.modelContent}>{content}</View> : content}
  </AdminEditorOverlay>;
}

function FieldInput({ field, row, draft, value, session, relation, disabled, onChange }: {
  row: AdminRow;
  field: FieldShape; draft: AdminDraft; value: DraftValue; session: SessionHost;
  relation?: Relation; disabled?: boolean; onChange: (value: DraftValue, selectedTitle?: string) => void;
}) {
  const t = useSettingsText();
  const label = t(...fieldLabel(field.name));
  const choices = fieldChoices(field);
  const selected = typeof value === 'string' ? value : '';
  if (upstreamKeysField(field.name)) return <UpstreamKeysInput label={label}
    values={Array.isArray(value) ? value.map(String) : [selected]} disabled={disabled} onChange={onChange} />;
  if (field.name === 'deleteAPIKeyIDs') {
    const registered = asRows(row.apiKeyItems).flatMap((key) =>
      typeof key.id === 'string' && typeof key.keyMasked === 'string' ? [{ value: key.id, label: key.keyMasked }] : []);
    if (registered.length === 0) return null;
    return <ChoiceList label={label} choices={registered} selected={parseChoices(value)} disabled={disabled}
      onChange={(keys) => onChange(JSON.stringify(keys))} />;
  }
  if (relation) return <RelationInput session={session} label={label} relation={relation} draft={draft}
    value={value} multiple={field.type === 'array'} numeric={field.type === 'integer' || field.itemType === 'integer'}
    required={field.required} disabled={disabled} onChange={onChange} />;
  if (field.type === 'boolean') return <SettingSwitch label={label} value={value === true} onChange={onChange} disabled={disabled} />;
  if (choices && (field.type === 'array' || field.name === 'kindsJSON')) {
    return <ChoiceList label={label} choices={choices.map(([choice, name]) => ({ value: choice, label: t(...name) }))}
      selected={parseChoices(value)} max={field.maxItems} disabled={disabled}
      onChange={(value) => onChange(JSON.stringify(value))} />;
  }
  if (choices) {
    const options = choices.filter(([value]) => value !== 'superadmin' || session.user.role === 'superadmin')
      .map(([value, name]) => ({ value, label: t(...name) }));
    if (!field.required) options.unshift({ value: '', label: t('未设置', 'Unset') });
    if (selected && !options.some((option) => option.value === selected)) options.unshift({ value: selected, label: t(...choiceLabel(selected)) });
    return <SettingPicker label={label} value={selected} onChange={onChange} disabled={disabled} options={options} />;
  }
  if (supportsStructuredField(field.name)) return <AdminStructuredField name={field.name} value={selected} session={session}
    disabled={disabled} onChange={onChange} />;
  const secret = secretField(field.name);
  const raw = field.type === 'object' || field.type === 'array' || /JSON$/.test(field.name) || field.name === 'propsSchema';
  return <SettingsField label={label}>
    <SettingsTextInput accessibilityLabel={label} value={selected} onChangeText={onChange} editable={!disabled}
      secureTextEntry={secret} multiline={!secret && (raw || longField(field.name))}
      autoCapitalize="none" autoCorrect={false} maxLength={field.maxLength}
      placeholder={dateTimeField(field.name) ? 'YYYY-MM-DD' : undefined}
      keyboardType={field.type === 'integer' || field.type === 'number' ? 'numbers-and-punctuation' : 'default'} />
    {secret && !field.required && <SettingNote>{t('留空保留已存凭据。', 'Leave blank to keep the stored credential.')}</SettingNote>}
    {raw && <SettingNote>{t('使用 JSON 格式。', 'Use JSON format.')}</SettingNote>}
    {field.name === 'headersJSON' && redactedHeader(value) && <SettingNote>
      {t('星号为服务端脱敏值。修改请求头时请填写实际值。', 'The server masks stored header values. Enter the actual values when changing these headers.')}
    </SettingNote>}
  </SettingsField>;
}

function UpstreamKeysInput({ label, values, disabled, onChange }: {
  label: string; values: string[]; disabled?: boolean; onChange: (value: string[]) => void;
}) {
  const t = useSettingsText();
  return <View style={styles.field}>
    {values.map((value, index) => <SettingInput key={index} label={values.length > 1 ? `${label} ${index + 1}` : label}
      value={value} editable={!disabled} secureTextEntry autoCapitalize="none" autoCorrect={false}
      onChangeText={(next) => onChange(values.map((current, row) => index === row ? next : current))} />)}
    <SettingActions><SettingButton label={t('添加一条密钥', 'Add a key')} disabled={disabled}
      onPress={() => onChange([...values, ''])} /></SettingActions>
  </View>;
}

function ChoiceList({ label, choices, selected, max, disabled, onChange }: {
  label: string; choices: { value: string; label: string }[]; selected: string[]; max?: number;
  disabled?: boolean; onChange: (value: string[]) => void;
}) {
  const t = useSettingsText();
  const [open, setOpen] = useState(false);
  const complete = [...choices, ...selected.filter((value) => !choices.some((choice) => value === choice.value)).map((value) => ({ value, label: value }))];
  const summary = selected.map((value) => complete.find((choice) => choice.value === value)?.label).join(', ');
  return <>
    <SettingItem title={label} detail={summary}>
      <SettingButton label={t('选择', 'Select')} disabled={disabled} onPress={() => setOpen(true)} />
    </SettingItem>
    {open && <SettingDialog title={label} onClose={() => setOpen(false)}>
      {complete.map((choice) => {
        const checked = selected.includes(choice.value);
        return <SettingSwitch key={choice.value} label={choice.label} value={checked}
          disabled={!checked && max !== undefined && selected.length >= max}
          onChange={(enabled) => onChange(enabled ? [...selected, choice.value] : selected.filter((value) => value !== choice.value))} />;
      })}
      <SettingButton label={t('完成', 'Done')} primary onPress={() => setOpen(false)} />
    </SettingDialog>}
  </>;
}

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
  field: { gap: 4 },
  fieldRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  fieldColumn: { flex: 1, minWidth: 0 },
  stackedFields: { gap: 12 },
  modelContent: { gap: 16 },
  modelOther: { gap: 16 },
  circuitNote: { fontSize: 12, lineHeight: 20 },
  sections: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  sectionLine: { borderTopWidth: StyleSheet.hairlineWidth },
  sectionHeading: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  sectionTrigger: { flex: 1, minHeight: 44, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  sectionTitle: { fontSize: 12, lineHeight: 16, flexShrink: 1 },
  activeSection: { fontWeight: '500' },
  sectionContent: { gap: 12, paddingBottom: 16 },
  option: { paddingVertical: 8, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  optionText: { flex: 1, minWidth: 0, gap: 3 },
});
