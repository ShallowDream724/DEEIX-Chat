import { formatProviderImportLink, MAX_PROVIDER_IMPORT_ENTRIES, modelProtocolLabel, PROVIDER_IMPORT_PROTOCOLS, type ProviderImportProtocol } from '@deeix/core';
import { setStringAsync } from 'expo-clipboard';
import { Check, Copy, Plus, Trash2 } from 'lucide-react-native';
import { useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSettingsText } from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminConfigBadge, AdminConfigButton, AdminConfigDialog, AdminConfigHint, AdminConfigInput, AdminConfigSelect } from './AdminConfigLayout';

type Draft = { id: number; baseURL: string; apiKey: string; protocol: ProviderImportProtocol | ''; name: string };
type DraftKey = 'baseURL' | 'apiKey' | 'protocol' | 'name';
const emptyDraft = { baseURL: '', apiKey: '', protocol: '' as const, name: '' };

export function AdminByokImportLink({ origin, onClose }: { origin: string; onClose: () => void }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const nextID = useRef(1);
  const [drafts, setDrafts] = useState<Draft[]>([{ id: 0, ...emptyDraft }]);
  const [copiedLink, setCopiedLink] = useState('');
  const [copyFailed, setCopyFailed] = useState(false);
  const link = formatProviderImportLink(origin, drafts.map(({ baseURL, apiKey, protocol, name }) => ({
    baseURL, apiKey, protocol: protocol || null, name,
  })));
  const multiple = drafts.length > 1;
  const options = [{ value: '', label: t('自动识别', 'Auto-detect') },
    ...PROVIDER_IMPORT_PROTOCOLS.map((value) => ({ value, label: modelProtocolLabel([value]) }))];
  function update(id: number, key: DraftKey, value: string) {
    setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, [key]: value } : draft));
    setCopyFailed(false);
  }

  return <AdminConfigDialog title={t('导入链接', 'Import link')} maxWidth={520} onClose={onClose}
    detail={t('用户打开链接并确认后即可添加服务商。', 'Users open the link and confirm to add the provider.')}
    actions={<AdminConfigButton label={t('关闭', 'Close')} primary onPress={onClose} />}>
    <View style={styles.link}>
      <AdminConfigHint>{t('链接', 'Link')}</AdminConfigHint>
      <View style={styles.actionLine}>
        <View style={styles.flex}><AdminConfigInput label={t('链接', 'Link')} value={link} readOnly selectTextOnFocus /></View>
        <AdminConfigButton label={copiedLink === link ? t('已复制', 'Copied') : t('复制链接', 'Copy link')}
          icon={copiedLink === link ? Check : Copy} iconOnly ghost onPress={() => {
            void setStringAsync(link).then((written) => {
              setCopyFailed(!written);
              if (written) setCopiedLink(link);
            }, () => setCopyFailed(true));
          }} />
      </View>
      {copyFailed && <AdminConfigHint error>{t('复制失败', 'Could not copy link')}</AdminConfigHint>}
      <AdminConfigHint>{multiple ? t('包含多个服务时，每个服务的地址与 API Key 都需填写。', 'With several services, fill in the base URL and API key for each.')
        : t('填写下表参数自动生成，留空的保留 {address}、{key} 占位符。', 'Fill in the table to build the link. Empty fields keep the {address} and {key} placeholders.')}</AdminConfigHint>
    </View>
    {drafts.map((draft, index) => {
      const title = t(`服务 ${index + 1}`, `Service ${index + 1}`);
      const textField = (id: 'baseURL' | 'apiKey' | 'name', name: string, label: string, required?: boolean) =>
        <Parameter name={name} required={required}>
          <AdminConfigInput label={label} placeholder={label} value={draft[id]} autoCapitalize="none" autoCorrect={false}
            autoComplete="off" right={false} style={styles.parameterInput} onChangeText={(value) => update(draft.id, id, value)} />
        </Parameter>;
      return <View key={draft.id} style={styles.entry}>
        {multiple && <View style={styles.actionLine}>
          <Text style={[styles.title, styles.flex, { color: colors.foreground }]}>{title}</Text>
          <AdminConfigButton label={t(`移除${title}`, `Remove ${title}`)} icon={Trash2} iconOnly ghost
            onPress={() => setDrafts((current) => current.filter((item) => item.id !== draft.id))} />
        </View>}
        <View style={[styles.table, { borderColor: colors.border }]}>
          <Parameter name={t('参数', 'Parameter')} heading><AdminConfigHint>{t('值', 'Value')}</AdminConfigHint></Parameter>
          {textField('baseURL', 'url', t('服务地址', 'Base URL'), true)}
          {textField('apiKey', 'key', t('API Key', 'API key'), true)}
          <Parameter name="protocol">
            <AdminConfigSelect label={t('接口协议', 'Protocol')} value={draft.protocol} options={options}
              onChange={(value) => update(draft.id, 'protocol', value)} />
          </Parameter>
          {textField('name', 'name', t('服务名称', 'Name'))}
        </View>
      </View>;
    })}
    <AdminConfigButton label={t('添加服务', 'Add service')} ghost icon={Plus} disabled={drafts.length >= MAX_PROVIDER_IMPORT_ENTRIES}
      onPress={() => {
        const id = nextID.current++;
        setDrafts((current) => [...current, { id, ...emptyDraft }]);
      }} />
  </AdminConfigDialog>;
}

function Parameter({ name, required, heading, children }: {
  name: string; required?: boolean; heading?: boolean; children: ReactNode;
}) {
  const { colors } = useMobileTheme();
  const t = useSettingsText();
  return <View style={[styles.parameter, { borderBottomColor: colors.border }]}>
    <View style={styles.parameterKey}>
      <Text style={[styles.title, { color: heading ? colors.muted : colors.foreground }]}>{name}</Text>
      {required && <AdminConfigBadge filled>{t('必填', 'Required')}</AdminConfigBadge>}
    </View>
    <View style={styles.flex}>{children}</View>
  </View>;
}

const styles = StyleSheet.create({
  link: { gap: 4 },
  entry: { gap: 4 },
  actionLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  flex: { flex: 1, minWidth: 0 },
  title: { fontSize: 12, lineHeight: 16, includeFontPadding: false },
  table: { borderWidth: 1, borderRadius: 6, overflow: 'hidden' },
  parameter: { flexDirection: 'row', gap: 5, alignItems: 'center', minHeight: 34, paddingHorizontal: 8, paddingVertical: 5,
    borderBottomWidth: StyleSheet.hairlineWidth },
  parameterKey: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4, width: 116 },
  parameterInput: { height: 28, textAlign: 'left' },
});
