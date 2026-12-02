import { setStringAsync } from 'expo-clipboard';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { StyleSheet, View } from 'react-native';
import { clearCacheFile } from '../chat/ui/cache-file';
import type { SessionHost } from '../session/host';
import {
  ActionState, confirmSetting, SettingActions, SettingButton, SettingDialog, SettingItem, SettingNote,
  useSettingAction, useSettingsText,
} from '../settings/controls';
import { AdminResourceForm, adminRequest } from './AdminResourceForm';
import { asRows, isRow } from './admin-resource-data';
import type { AdminRow, BatchSpec, Resource } from './admin-types';
import { useState } from 'react';

const blank: AdminRow = {};

export function AdminBatchOperations({ session, resource, rows, parent, onClose, onChanged }: {
  session: SessionHost; resource: Resource; rows: AdminRow[]; parent?: string;
  onClose: () => void; onChanged: () => void;
}) {
  const t = useSettingsText();
  const active = useSettingAction();
  const [edit, setEdit] = useState<BatchSpec>();
  const [summary, setSummary] = useState<{ succeeded: number; failed: string[] }>();
  const nameFor = (row: AdminRow) => String(row[resource.title ?? 'name'] ?? row[resource.key ?? 'id'] ?? '');
  const title = t(`已选 ${rows.length} 项`, `${rows.length} selected`);
  const publish = (value: unknown) => {
    setEdit(undefined);
    setSummary(value as { succeeded: number; failed: string[] });
    onChanged();
  };

  async function submit(spec: BatchSpec, body: AdminRow) {
    const requests = spec.requests(rows, body, parent);
    if (!requests.length) throw new Error(t('选中的记录中没有可处理项。', 'No eligible selected records.'));
    const succeeded: AdminRow[] = [];
    const failed: string[] = [];
    for (const request of requests) {
      try {
        const result = await adminRequest(session, request.path, request.method, request.body);
        if (spec.output) {
          if (!isRow(result) || typeof result.code !== 'string' || !request.row) throw new Error(t('兑换码不可用。', 'Code unavailable.'));
          succeeded.push({ ...request.row, code: result.code });
          continue;
        }
        const details = isRow(result) ? asRows(result.results) : [];
        if (details.length && details.every((row) => row.status === 'deleted' || row.status === 'not_found' || row.status === 'failed')) {
          for (const row of details) {
            if (row.status === 'deleted') succeeded.push(row);
            else failed.push(`#${row.id ?? '?'} · ${String(row.error || row.status)}`);
          }
          continue;
        }
        const targets = request.body && Object.values(request.body).find(Array.isArray);
        succeeded.push(...Array.from({ length: targets?.length ?? 1 }, () => blank));
      } catch (error) {
        const target = request.row && nameFor(request.row);
        failed.push([target, error instanceof Error ? error.message : String(error)].filter(Boolean).join(' · '));
      }
    }
    if (spec.output && succeeded.length) {
      if (spec.output === 'copy-codes') await setStringAsync(succeeded.map((row) => row.code).join('\n'));
      else await shareCodes(succeeded, t('设备当前无法分享文件。', 'Sharing is unavailable on this device.'));
    }
    return { succeeded: succeeded.length, failed };
  }

  function open(spec: BatchSpec) {
    if (spec.fields) {
      setEdit(spec);
      return;
    }
    const run = () => void active.run(async () => publish(await submit(spec, blank)));
    if (spec.confirm) {
      confirmSetting(t(...spec.label), title, { cancel: t('取消', 'Cancel'), confirm: t('确认', 'Confirm') }, run);
    } else run();
  }

  if (edit) return <AdminResourceForm session={session} form={{
    path: '', method: 'POST', fields: edit.fields ?? [], relations: edit.relations, defaults: edit.defaults,
  }} row={blank} path="" title={t(...edit.label)} existing={false} confirm={edit.confirm}
    onSubmit={(body) => submit(edit, body)} onSaved={publish} onClose={() => setEdit(undefined)} />;

  return <SettingDialog title={title} onClose={onClose}>
    {summary ? <>
      <SettingItem title={t('已完成', 'Completed')} detail={String(summary.succeeded)} />
      <SettingItem title={t('未完成', 'Incomplete')} detail={String(summary.failed.length)} />
      {summary.failed.map((failure, index) => <SettingNote key={index} error>{failure}</SettingNote>)}
      <SettingActions><SettingButton label={t('完成', 'Done')} primary onPress={onClose} /></SettingActions>
    </> : <>
      <View style={styles.actions}>
        {resource.batch?.map((spec) => <SettingButton key={spec.label[1]} label={t(...spec.label)} danger={spec.confirm}
          disabled={active.busy} onPress={() => open(spec)} />)}
      </View>
      <ActionState state={active} />
    </>}
  </SettingDialog>;
}

async function shareCodes(rows: AdminRow[], unavailable: string) {
  if (!await isAvailableAsync()) throw new Error(unavailable);
  const folder = new Directory(Paths.cache, `deeix-redemption-${randomUUID()}`);
  folder.create();
  const file = new File(folder, 'redemption-codes.json');
  try {
    file.write(JSON.stringify({ exportedAt: new Date().toISOString(), total: rows.length, results: rows }, null, 2));
    await shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: file.name });
  } finally {
    clearCacheFile(file);
    try { folder.delete(); } catch { /* Cache eviction can finish cleanup. */ }
  }
}

const styles = StyleSheet.create({ actions: { gap: 8 } });
