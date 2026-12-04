import { randomUUID } from 'expo-crypto';
import { Pin, PinOff, Plus, Trash2 } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';
import { useSettingsText } from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import {
  AdminConfigButton, AdminConfigField, AdminConfigHint, AdminConfigInput, AdminConfigList, AdminConfigSelect, AdminConfigSwitch,
} from './AdminConfigLayout';
import { asRows, isRow, parseChoices } from './admin-resource-data';
import type { AdminRow } from './admin-types';

type ControlType = 'text' | 'select' | 'number' | 'boolean';
type Parameter = {
  id: string; path: string; value: string; label: string; description: string; type: ControlType; options: string;
  locked: boolean; placement: 'menu' | 'toolbar'; source?: AdminRow;
};

function flattenDefaults(value: unknown, prefix: string[] = []): [string, unknown][] {
  if (isRow(value)) return Object.entries(value).flatMap(([key, child]) => flattenDefaults(child, [...prefix, key]));
  return prefix.length ? [[prefix.join('.'), value]] : [];
}

function toType(value: unknown): ControlType {
  if (value === 'select' || value === 'number' || value === 'boolean') return value;
  return 'text';
}

export function modelParameters(payload: AdminRow): Parameter[] {
  const defaults = new Map(flattenDefaults(payload.defaultOptions));
  const configured = new Set<string>();
  const locks = new Set(parseChoices(payload.lockedOptionPaths));
  const controls = asRows(payload.optionControls);
  const parameters = controls.map((control): Parameter => {
    const path = String(control.path ?? '');
    configured.add(path);
    return {
      id: randomUUID(), path, value: defaults.has(path) ? JSON.stringify(defaults.get(path)) : '',
      label: String(control.label ?? ''), description: String(control.description ?? ''), type: toType(control.type),
      options: parseChoices(control.options).join(', '), locked: locks.has(path) || control.locked === true,
      placement: control.placement === 'toolbar' ? 'toolbar' : 'menu', source: control,
    };
  });
  for (const [path, value] of defaults) {
    if (configured.has(path)) continue;
    parameters.push({
      id: randomUUID(), path, value: JSON.stringify(value), label: '', description: '', options: '',
      type: toType(typeof value), locked: locks.has(path), placement: 'menu',
    });
  }
  return parameters;
}

const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
function pathSegments(path: string) {
  return path.split('.').map((part) => part.trim());
}

function optionsFor(value: string) {
  return [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))];
}

function optionValue(value: string): unknown {
  try { return JSON.parse(value); } catch { return value.trim(); }
}

export function parametersValid(rows: Parameter[]) {
  const seen = new Set<string>();
  for (const row of rows) {
    const parts = pathSegments(row.path);
    const path = parts.join('.');
    if (parts.some((part) => !part || unsafeKeys.has(part)) || seen.has(path) ||
      (row.type === 'select' && !optionsFor(row.options).length) || (row.locked && !row.value.trim())) return false;
    if (row.value.trim() && rows.some((other) => other !== row && other.value.trim() &&
      pathSegments(other.path).join('.').startsWith(path + '.'))) return false;
    seen.add(path);
  }
  return true;
}

function writeDefault(target: AdminRow, keys: string[], value: unknown) {
  let parent = target;
  for (const key of keys.slice(0, -1)) {
    const existing = parent[key];
    const next = isRow(existing) ? existing : Object.create(null) as AdminRow;
    parent[key] = next;
    parent = next;
  }
  parent[keys[keys.length - 1]] = value;
}

export function applyModelParameters(payload: AdminRow, rows: Parameter[]) {
  const defaults: AdminRow = Object.create(null);
  const locked = new Set<string>();
  const placement = new Map<string, Parameter['placement']>();
  const controls = rows.map((row) => {
    const path = pathSegments(row.path);
    const key = path.join('.');
    const output: AdminRow = { ...row.source, path: key, type: row.type };
    if (row.value.trim()) writeDefault(defaults, path, optionValue(row.value));
    if (row.locked) locked.add(key);
    if (row.type !== 'text') placement.set(key, row.placement);
    for (const field of ['label', 'description'] as const) {
      if (row[field].trim()) output[field] = row[field].trim();
      else delete output[field];
    }
    if (row.type === 'select') output.options = optionsFor(row.options);
    else delete output.options;
    if (row.placement === 'toolbar' || row.source?.placement !== undefined) output.placement = row.placement;
    if (row.source?.locked !== undefined) {
      if (row.locked) output.locked = true;
      else delete output.locked;
    }
    return output;
  });
  if (Object.keys(defaults).length) payload.defaultOptions = defaults;
  else delete payload.defaultOptions;
  if (controls.length) payload.optionControls = controls;
  else delete payload.optionControls;
  if (locked.size) payload.lockedOptionPaths = [...locked];
  else delete payload.lockedOptionPaths;
  if (Array.isArray(payload.controls)) {
    payload.controls = payload.controls.map((control: unknown) => {
      if (!isRow(control)) return control;
      const next = placement.get(String(control.path ?? control.optionPath ?? control.id ?? ''));
      return next ? { ...control, placement: next } : control;
    });
  }
}

export function AdminModelParameters({ rows, onChange }: { rows: Parameter[]; onChange: (rows: Parameter[]) => void }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const typeOptions: readonly { value: ControlType; label: string }[] = [
    { value: 'text', label: t('文本', 'Text') }, { value: 'select', label: t('选项', 'Select') },
    { value: 'number', label: t('数字', 'Number') }, { value: 'boolean', label: t('开关', 'Switch') },
  ];
  return <AdminConfigList>
    <AdminConfigHint>{t('配置用户可见的模型参数；填写默认值时会同步作为该参数的请求默认值。', 'Configure user-visible model parameters. Entered default values are also used in requests.')}</AdminConfigHint>
    {rows.map((row, index) => {
      const update = (patch: Partial<Parameter>) => onChange(rows.map((item) => item.id === row.id ? { ...item, ...patch } : item));
      const textField = (field: 'path' | 'value' | 'label' | 'description' | 'options', label: string, placeholder?: string) =>
        <AdminConfigField label={label} stacked control={<AdminConfigInput label={label} value={row[field]} placeholder={placeholder}
          autoCapitalize="none" autoCorrect={false} onChangeText={(next) => update({ [field]: next })} />} />;
      const type = t('类型', 'Type');
      return <View key={row.id} style={index > 0 ? [styles.parameterGroup, { borderTopColor: colors.border }] : undefined}>
        <AdminConfigList inset>
        {textField('path', t('参数', 'Parameter'), 'temperature')}
        {textField('value', t('默认值', 'Default value'), '0.7')}
        <AdminConfigField label={t('不可修改', 'Locked')} control={<AdminConfigSwitch label={t('不可修改', 'Locked')} value={row.locked}
          onChange={(locked) => update({ locked })} />} />
        <AdminConfigField label={type} control={<AdminConfigSelect label={type} value={row.type} options={typeOptions}
          onChange={(value) => update({ type: toType(value) })} />} />
        {textField('label', t('名称', 'Name'), t('显示名称', 'Display name'))}
        {textField('description', t('说明', 'Description'))}
        {row.type === 'select' && textField('options', t('选项', 'Options'), t('下拉选项，用逗号分隔', 'Comma-separated options'))}
        <View style={styles.actions}>
          {row.type !== 'text' && <AdminConfigButton ghost label={row.placement === 'toolbar'
            ? t('取消默认固定到输入框', 'Unpin from the composer') : t('默认固定到输入框', 'Pin to the composer')}
            icon={row.placement === 'toolbar' ? PinOff : Pin}
            onPress={() => update({ placement: row.placement === 'toolbar' ? 'menu' : 'toolbar' })} />}
          <AdminConfigButton label={t('移除参数', 'Remove parameter')} icon={Trash2} iconOnly ghost
            onPress={() => onChange(rows.filter((item) => item.id !== row.id))} />
        </View>
        </AdminConfigList>
      </View>;
    })}
    {!rows.length && <AdminConfigHint>{t('暂无参数', 'No parameters')}</AdminConfigHint>}
    <AdminConfigButton label={t('新增', 'Add')} icon={Plus} onPress={() => onChange([...rows, {
      id: randomUUID(), path: '', value: '', label: '', description: '', type: 'text', options: '', locked: false, placement: 'menu',
    }])} />
  </AdminConfigList>;
}

const styles = StyleSheet.create({
  parameterGroup: { borderTopWidth: 1, paddingTop: 12 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
});
