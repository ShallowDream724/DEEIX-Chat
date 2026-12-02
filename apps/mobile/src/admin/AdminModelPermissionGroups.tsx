import type { ModelPermissionGroupsResponse, PermissionGroupListResponse } from '@deeix/api-contract';
import { useCallback, useState } from 'react';
import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import { ResourceState, SettingNote, useSettingsText } from '../settings/controls';
import { AdminModelField } from './AdminModelFormFields';
import { AdminModelMultiSelect } from './AdminModelMultiSelect';

const noGroups: ModelPermissionGroupsResponse = {
  manualGroupIDs: [], matchedGroupIDs: [], effectiveGroupIDs: [], unassigned: false,
};
const modelGroupPath = (modelID: number) => `/admin/models/${modelID}/permission-groups`;

export function saveAdminModelPermissionGroups(session: SessionHost, modelID: number, groupIDs: number[]) {
  return settingRequest<ModelPermissionGroupsResponse>(session, modelGroupPath(modelID), 'PUT', { groupIDs });
}

export function useAdminModelPermissionGroups(session: SessionHost, modelID: number | undefined, enabled: boolean) {
  const loadGroups = useCallback((signal: AbortSignal) =>
    settingRequest<PermissionGroupListResponse>(session, '/admin/permission-groups', 'GET', undefined, signal), [session]);
  const loadAssignment = useCallback((signal: AbortSignal) => modelID
    ? settingRequest<ModelPermissionGroupsResponse>(session, modelGroupPath(modelID), 'GET', undefined, signal)
    : Promise.resolve(noGroups), [session, modelID]);
  const groups = useSettingsResource(loadGroups, enabled);
  const assignment = useSettingsResource(loadAssignment, enabled);
  const [updated, setUpdated] = useState<ModelPermissionGroupsResponse>();
  const [selection, setSelection] = useState<number[]>();
  const saved = updated ?? assignment.value;
  const originalIDs = saved?.manualGroupIDs ?? [];
  const groupIDs = selection ?? originalIDs;
  const changed = !!selection && (selection.length !== originalIDs.length || selection.some((id) => !originalIDs.includes(id)));
  return {
    groups, assignment, saved, groupIDs, changed, setSelection,
    onSaved: (saved: ModelPermissionGroupsResponse) => {
      setUpdated(saved);
      setSelection(undefined);
    },
  };
}

export function AdminModelPermissionGroups({ state, disabled }: {
  state: ReturnType<typeof useAdminModelPermissionGroups>; disabled?: boolean;
}) {
  const t = useSettingsText();
  const label = t('权限组', 'Permission groups');
  const { groups, assignment, saved, groupIDs, setSelection } = state;
  const unassigned = saved?.unassigned === true && !saved.effectiveGroupIDs?.length && !groupIDs.length;
  const options = (groups.value?.results ?? []).map(({ id, name }) => ({
    value: id, label: name, badge: saved?.matchedGroupIDs?.includes(id) ? t('自动', 'Auto') : undefined,
  }));
  return <AdminModelField label={label}>
    <AdminModelMultiSelect label={label} placeholder={t('选择权限组', 'Select permission groups')}
      emptyLabel={t('暂无权限组', 'No permission groups')} menuWidth={320} selected={groupIDs}
      disabled={disabled || !saved || !groups.value} options={options} onChange={setSelection} />
    {groups.error && <ResourceState error={groups.error} retry={groups.retry} />}
    {assignment.error && <ResourceState error={assignment.error} retry={assignment.retry} />}
    <SettingNote error={unassigned}>{unassigned
      ? t('当前模型未命中任何权限组，用户侧不可访问。', 'This model does not match any permission group and is hidden from users.')
      : t('手动加入指定权限组；自动规则由权限组配置决定。', 'Manually add this model to permission groups. Automatic rules stay managed by permission groups.')}</SettingNote>
  </AdminModelField>;
}
