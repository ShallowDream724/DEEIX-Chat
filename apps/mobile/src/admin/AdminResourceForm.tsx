import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, ChevronRight } from 'lucide-react-native';
import { readData, type SessionHost } from '../session/host';
import { useSettingsResource } from '../settings/api';
import {
  ActionState, confirmSetting, ResourceState, SettingActions, SettingButton, SettingDialog, SettingInput,
  SettingItem, SettingNote, SettingPicker, SettingSwitch, useSettingAction, useSettingsText,
} from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminStructuredField, supportsStructuredField } from './AdminStructuredFields';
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

export function AdminResourceForm({ session, form, row, path, prefill, title, existing, confirm, onSubmit, onSaved, onClose }: {
  session: SessionHost; form: FormSpec; row: AdminRow; path: string; prefill?: string; title: string;
  existing: boolean; confirm?: boolean; onSubmit?: (body: AdminRow) => Promise<unknown>; onSaved: (result: unknown) => void; onClose: () => void;
}) {
  const load = useCallback((signal: AbortSignal) => prefill ? adminRequest(session, prefill, 'GET', undefined, signal) : Promise.resolve(row),
    [prefill, row, session]);
  const details = useSettingsResource(load, Boolean(prefill));
  const completeRow = prefill ? details.value : row;
  return <SettingDialog title={title} onClose={onClose}>
    {isRow(completeRow)
      ? <FormFields {...{ session, form, row: completeRow, path, existing, confirm, title, onSubmit, onSaved, onClose }} />
      : <ResourceState error={details.error} retry={details.retry} />}
  </SettingDialog>;
}

function FormFields({ session, form, row, path, existing, confirm, title, onSubmit, onSaved, onClose }: {
  session: SessionHost; form: FormSpec; row: AdminRow; path: string; existing: boolean;
  confirm?: boolean; title: string; onSubmit?: (body: AdminRow) => Promise<unknown>; onSaved: (result: unknown) => void; onClose: () => void;
}) {
  const t = useSettingsText();
  const [original] = useState(() => createDraft(form, row));
  const [draft, setDraft] = useState<AdminDraft>(original);
  const state = useSettingAction();
  const canSave = !state.busy && (!existing || JSON.stringify(draft) !== JSON.stringify(original));

  function save() {
    void state.run(async () => {
      const body = buildBody(form, draft, original, existing, t);
      const result = onSubmit ? await onSubmit(body) : await adminRequest(session, path, form.method, body);
      onSaved(result);
    });
  }

  const fields = form.fields.filter((field) => !form.omit?.includes(field.name));
  fields.sort((a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required)));
  return <>
    {fields.map((field) => <FieldInput key={field.name} field={field} value={draft[field.name]}
      session={session} relation={form.relations?.[field.name]} row={row} draft={draft} disabled={state.busy}
      onChange={(value) => setDraft((previous) => ({
        ...previous, [field.name]: value,
        ...(field.name === 'upstreamID' && previous.upstreamID !== value ? { upstreamModelID: '' } : {}),
        ...(field.name === 'clearAPIKey' && value ? { apiKey: '' } : {}),
        ...(field.name === 'apiKey' && value ? { clearAPIKey: false } : {}),
      }))} />)}
    <ActionState state={state} />
    <SettingActions>
      <SettingButton label={existing ? t('保存', 'Save') : t('提交', 'Submit')} primary danger={confirm} disabled={!canSave}
        onPress={() => confirm ? confirmSetting(title, t('提交本次操作？', 'Submit this action?'), {
          cancel: t('取消', 'Cancel'), confirm: t('确认', 'Confirm'),
        }, save) : save()} />
      <SettingButton label={t('取消', 'Cancel')} disabled={state.busy} onPress={onClose} />
    </SettingActions>
  </>;
}

function FieldInput({ field, row, draft, value, session, relation, disabled, onChange }: {
  row: AdminRow;
  field: FieldShape; draft: AdminDraft; value: DraftValue; session: SessionHost;
  relation?: Relation; disabled?: boolean; onChange: (value: DraftValue) => void;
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
  return <View style={styles.field}>
    <SettingInput label={label} value={selected} onChangeText={onChange} editable={!disabled}
      secureTextEntry={secret} multiline={!secret && (raw || longField(field.name))}
      autoCapitalize="none" autoCorrect={false} maxLength={field.maxLength}
      placeholder={dateTimeField(field.name) ? 'YYYY-MM-DD' : undefined}
      keyboardType={field.type === 'integer' || field.type === 'number' ? 'numbers-and-punctuation' : 'default'} />
    {secret && !field.required && <SettingNote>{t('留空保留已存凭据。', 'Leave blank to keep the stored credential.')}</SettingNote>}
    {raw && <SettingNote>{t('使用 JSON 格式。', 'Use JSON format.')}</SettingNote>}
    {field.name === 'headersJSON' && redactedHeader(value) && <SettingNote>
      {t('星号为服务端脱敏值。修改请求头时请填写实际值。', 'The server masks stored header values. Enter the actual values when changing these headers.')}
    </SettingNote>}
  </View>;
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
  disabled?: boolean; required?: boolean; multiple?: boolean; numeric?: boolean; onChange: (value: DraftValue) => void;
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
        onChange(multiple ? keys.map((key) => numeric ? Number(key) : key) : keys[0] ?? '');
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
  option: { paddingVertical: 8, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  optionText: { flex: 1, minWidth: 0, gap: 3 },
});
