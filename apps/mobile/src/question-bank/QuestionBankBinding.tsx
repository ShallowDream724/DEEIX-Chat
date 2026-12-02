import { getStringAsync } from 'expo-clipboard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, StyleSheet, Text, View } from 'react-native';
import { TextButton } from '../chat/ui/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { clearQuestionBankBinding, hasQuestionBankBinding, importQuestionBankBinding, importQuestionBankConfig, openQuestionBankLogin, QuestionBankImportError, type BankOwner } from './binding';

type Props = { owner: BankOwner; openWhenRequired?: boolean; onBound?: () => void; onUnbound?: () => void };
// The composer supplies one owner object per signed-in session. Cancelling the
// browser should leave the worksheet usable until the user chooses to try again.
const promptedOwners = new WeakSet<BankOwner>();

export function QuestionBankBinding(props: Props) {
  return <BindingSettings key={JSON.stringify([props.owner.origin, props.owner.userId])} {...props} />;
}

function BindingSettings({ owner, openWhenRequired = false, onBound, onUnbound }: Props) {
  const { origin, userId } = owner;
  const { colors } = useMobileTheme();
  const [bound, setBound] = useState<boolean>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  const inFlight = useRef(false);

  useEffect(() => {
    active.current = true;
    void hasQuestionBankBinding({ origin, userId }).then((value) => { if (active.current) setBound(value); }).catch(() => {
      if (!active.current) return;
      setBound(false);
      setError('无法读取当前的题库绑定。');
    });
    return () => { active.current = false; };
  }, [origin, userId]);

  const perform = useCallback(async (action: () => Promise<void>, message: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setWorking(true);
    setError('');
    try { await action(); }
    catch (reason) { if (active.current) setError(reason instanceof QuestionBankImportError ? reason.message : message); }
    finally {
      inFlight.current = false;
      if (active.current) setWorking(false);
    }
  }, []);

  useEffect(() => {
    if (!openWhenRequired || bound !== false || error || promptedOwners.has(owner)) return;
    const open = () => {
      if (AppState.currentState !== 'active' || inFlight.current || promptedOwners.has(owner)) return;
      promptedOwners.add(owner);
      void perform(openQuestionBankLogin, '无法打开移动云盘登录页，请重试。');
    };
    open();
    const listener = AppState.addEventListener('change', open);
    return () => listener.remove();
  }, [openWhenRequired, bound, error, owner, perform]);

  async function bind(source: 'file' | 'paste') {
    if (source === 'paste') {
      const config = await getStringAsync();
      if (!active.current) return;
      await importQuestionBankConfig(owner, config);
    } else if (!await importQuestionBankBinding(owner)) return;
    if (!active.current) return;
    promptedOwners.delete(owner);
    setBound(true);
    onBound?.();
  }

  if (bound === undefined) return <ActivityIndicator accessibilityLabel="正在读取题库绑定" color={colors.muted} />;
  return <View style={styles.stack}>
    <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>移动云盘题库</Text>
    <Text style={[styles.description, { color: colors.muted }]}>
      {bound ? '当前题框由移动云盘查询。' : '在装有题库导出助手的浏览器中登录云盘，然后复制配置或下载 config.json。'}
    </Text>
    {error ? <Text accessibilityLiveRegion="polite" style={[styles.description, { color: colors.danger }]}>{error}</Text> : null}
    <View style={styles.actions}>
      {!bound && <TextButton label="登录移动云盘" colors={colors} primary disabled={working}
        onPress={() => void perform(openQuestionBankLogin, '无法打开移动云盘登录页，请重试。')} />}
      <TextButton label="粘贴配置" colors={colors} disabled={working}
        onPress={() => void perform(() => bind('paste'), '无法导入剪贴板中的配置。')} />
      <TextButton label="选择配置文件" colors={colors} disabled={working}
        onPress={() => void perform(() => bind('file'), '无法导入配置文件。')} />
      {bound ? <TextButton label="解除绑定" colors={colors} danger disabled={working}
        onPress={() => void perform(async () => {
          await clearQuestionBankBinding(owner);
          if (!active.current) return;
          promptedOwners.add(owner);
          setBound(false);
          onUnbound?.();
        }, '无法解除绑定，请重试。')} /> : null}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 8 },
  title: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  description: { fontSize: 14, lineHeight: 21 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
});
