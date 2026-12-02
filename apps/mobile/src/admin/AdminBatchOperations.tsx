import { setStringAsync } from 'expo-clipboard';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { ArrowRight, ListChecks, Trash2 } from 'lucide-react-native';
import { useState } from 'react';
import { clearCacheFile } from '../chat/ui/cache-file';
import type { SessionHost } from '../session/host';
import {
  ActionState, confirmSetting, SettingActions, SettingButton, SettingDialog, SettingItem, SettingNote,
  useSettingAction, useSettingsText,
} from '../settings/controls';
import { AdminAction, AdminPopoverAction } from './AdminPageControls';
import { AdminResourceForm, adminRequest } from './AdminResourceForm';
import { asRows, isRow } from './admin-resource-data';
import type { AdminRow, BatchSpec, Resource } from './admin-types';

const blank: AdminRow = {};

export function AdminBatchOperations({ session, resource, rows, parent, compact, disabled, onChanged }: {
  session: SessionHost; resource: Resource; rows: AdminRow[]; parent?: string;
  compact: boolean; disabled?: boolean; onChanged: () => void;
}) {
  const t = useSettingsText();
  const active = useSettingAction();
  const [running, setRunning] = useState(false);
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
    const run = () => {
      setRunning(true);
      void active.run(async () => publish(await submit(spec, blank)));
    };
    if (spec.confirm) {
      confirmSetting(t(...spec.label), title, { cancel: t('取消', 'Cancel'), confirm: t('确认', 'Confirm') }, run);
    } else run();
  }

  const closeResult = () => { setRunning(false); setSummary(undefined); };
  return <>
    <AdminPopoverAction label={t('批量操作', 'Batch actions')} icon={ListChecks} iconOnly={compact}
      variant="toolbar" minWidth={240} disabled={disabled || !rows.length || active.busy}>
      {(close) => <>
        <SettingNote>{title}</SettingNote>
        {resource.batch?.map((spec) => <AdminAction key={spec.label[1]} label={t(...spec.label)} icon={spec.destructive ? Trash2 : ArrowRight}
          danger={spec.destructive} menuItem onPress={() => { close(); open(spec); }} />)}
      </>}
    </AdminPopoverAction>
    {edit && <AdminResourceForm session={session} form={{
      path: '', method: 'POST', fields: edit.fields ?? [], relations: edit.relations, defaults: edit.defaults,
    }} row={blank} path="" title={t(...edit.label)} existing={false} confirm={edit.confirm}
      onSubmit={(body) => submit(edit, body)} onSaved={publish} onClose={() => setEdit(undefined)} />}
    {(running || summary) && <SettingDialog title={t('批量操作', 'Batch actions')} onClose={() => { if (!active.busy) closeResult(); }}>
      {summary ? <>
        <SettingItem title={t('已完成', 'Completed')} detail={String(summary.succeeded)} />
        <SettingItem title={t('未完成', 'Incomplete')} detail={String(summary.failed.length)} />
        {summary.failed.map((failure, index) => <SettingNote key={index} error>{failure}</SettingNote>)}
      </> : <ActionState state={active} />}
      {!active.busy && <SettingActions><SettingButton label={t('完成', 'Done')} primary onPress={closeResult} /></SettingActions>}
    </SettingDialog>}
  </>;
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
