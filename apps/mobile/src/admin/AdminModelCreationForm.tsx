import { Pencil, Plus, Trash2 } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { SettingNote, useSettingsText } from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { saveAdminModelPermissionGroups } from './AdminModelPermissionGroups';
import { AdminAction } from './AdminPageControls';
import { adminRequest } from './admin-request';
import { AdminResourceForm } from './AdminResourceForm';
import { choiceLabel, isRow, resolvePath } from './admin-resource-data';
import type { AdminRow, FormSpec } from './admin-types';

type SourceLabels = Partial<Record<string, string>>;
type SourceDraft = { key: number; payload: AdminRow; labels: SourceLabels };

const emptyRow: AdminRow = {};
const sourceFields = new Set(['upstreamID', 'upstreamModelID', 'protocol', 'status', 'priority', 'weight']);

function sourceKey(body: AdminRow) {
  return `${String(body.upstreamID)}:${String(body.upstreamModelID)}:${String(body.protocol)}`;
}

export function AdminModelCreationForm({ session, form, path, title, bindingForm, modelPermissionGroups, onClose, onCreated }: {
  session: SessionHost; form: FormSpec; path: string; title: string; bindingForm: FormSpec;
  modelPermissionGroups?: boolean;
  onClose: () => void; onCreated: (failures: string[]) => void;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const nextKey = useRef(0);
  const [items, setItems] = useState<SourceDraft[]>([]);
  const [editor, setEditor] = useState<SourceDraft>();
  const labels = useRef<SourceLabels>({});
  const editForm: FormSpec = {
    ...bindingForm,
    fields: bindingForm.fields.filter((field) => sourceFields.has(field.name)).map((field) => {
      if (field.name === 'protocol') return { ...field, required: true };
      return field.type === 'integer' ? { ...field, minimum: 1 } : field;
    }),
  };

  function edit(item: SourceDraft) {
    labels.current = { ...item.labels };
    setEditor(item);
  }

  function sourceName({ payload, labels }: SourceDraft) {
    const upstream = labels.upstreamID || `#${payload.upstreamID}`;
    const model = labels.upstreamModelID || `#${payload.upstreamModelID}`;
    return `${upstream} / ${model}`;
  }

  async function create(body: AdminRow, groupIDs?: number[]) {
    const created = await adminRequest(session, path, form.method, body);
    if (!items.length && !groupIDs?.length) return [];

    const value = isRow(created) && isRow(created.model) ? created.model.id : undefined;
    const id = typeof value === 'number' && value > 0 ? value : undefined;
    const failures: string[] = [];
    if (groupIDs?.length) {
      try {
        if (!id) throw new Error(t('无法读取新模型的 ID。', 'The new model ID was unavailable.'));
        await saveAdminModelPermissionGroups(session, id, groupIDs);
      } catch (error) {
        failures.push(t('权限组保存失败。', 'Failed to save permission groups.') + ' ' + (error instanceof Error ? error.message : String(error)));
      }
    }
    if (items.length) {
      const target = resolvePath(bindingForm.path, emptyRow, id === undefined ? undefined : String(id));
      if (!target) return [...failures, t('无法读取新模型的 ID，请从模型列表继续绑定来源。', 'The new model ID was unavailable. Bind the sources from the model list.')];
      for (const item of items) {
        try {
          await adminRequest(session, target, bindingForm.method, item.payload);
        } catch (error) {
          failures.push(`${sourceName(item)} · ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    return failures;
  }

  return <AdminResourceForm session={session} form={form} row={emptyRow} path={path} title={title}
    existing={false} onClose={onClose} onSubmit={create} modelPermissionGroups={modelPermissionGroups}
    modelRouteProtocols={items.flatMap(({ payload }) => typeof payload.protocol === 'string' ? [payload.protocol] : [])}
    onSaved={(result) => onCreated(Array.isArray(result) ? result.filter((item): item is string => typeof item === 'string') : [])}
    additionalSections={[{
      id: 'initial-sources', title: t('绑定来源', 'Bind initial sources'), initiallyOpen: true,
      content: <>
        <View style={styles.tools}>
          <View style={styles.hint}>
            <SettingNote>{t('可选；留空则只创建平台模型。', 'Optional. Leave this blank to create only the platform model.')}</SettingNote>
          </View>
          <AdminAction label={t('添加来源', 'Add source')} icon={Plus} outline
            onPress={() => edit({ key: nextKey.current++, payload: emptyRow, labels: {} })} />
        </View>
        {items.map((item) => <View key={item.key} style={[styles.item, { borderColor: colors.border }]}>
          <View style={styles.copy}>
            <Text numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>{sourceName(item)}</Text>
            <Text numberOfLines={1} style={[styles.protocol, { color: colors.subtle }]}>{t(...choiceLabel(String(item.payload.protocol)))}</Text>
          </View>
          <AdminAction label={t('编辑来源', 'Edit source')} icon={Pencil} iconOnly onPress={() => edit(item)} />
          <AdminAction label={t('移除来源', 'Remove source')} icon={Trash2} iconOnly danger
            onPress={() => setItems((current) => current.filter(({ key }) => key !== item.key))} />
        </View>)}
        {editor && <AdminResourceForm key={editor.key} session={session} form={editForm} row={editor.payload} path=""
          title={t('绑定上游来源', 'Bind upstream source')} existing={false} submitLabel={t('应用', 'Apply')}
          onClose={() => setEditor(undefined)}
          onRelationLabel={(field, title) => { labels.current[field] = title; }}
          onSubmit={async (body) => {
            if (items.some((item) => item.key !== editor.key && sourceKey(item.payload) === sourceKey(body))) {
              throw new Error(t('已添加相同的上游、模型和协议。', 'A source with the same upstream, model, and protocol is already added.'));
            }
            const updated = { key: editor.key, payload: body, labels: { ...labels.current } };
            setItems((current) => current.some(({ key }) => key === editor.key)
              ? current.map((item) => item.key === editor.key ? updated : item)
              : [...current, updated]);
          }}
          onSaved={() => setEditor(undefined)} />}
      </>,
    }]} />;
}

const styles = StyleSheet.create({
  tools: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  hint: { flex: 1, minWidth: 0 },
  item: { minHeight: 44, flexDirection: 'row', gap: 4, alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 12, fontWeight: '500', lineHeight: 16 },
  protocol: { fontSize: 11, lineHeight: 15 },
  actions: { flexDirection: 'row' },
});
