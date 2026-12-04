import { getStringAsync } from 'expo-clipboard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, StyleSheet, Text, View } from 'react-native';
import { TextButton } from '../chat/ui/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { clearQuestionBankBinding, hasQuestionBankBinding, importQuestionBankBinding, importQuestionBankConfig, QuestionBankImportError, saveQuestionBankLogin, type BankOwner } from './binding';
import { QuestionBankLogin } from './QuestionBankLogin';

type Props = { owner: BankOwner; promptedOwners: WeakSet<BankOwner>; openWhenRequired?: boolean; onBound?: () => void; onUnbound?: () => void };

export function QuestionBankBinding(props: Props) {
  return <BindingSettings key={JSON.stringify([props.owner.origin, props.owner.userId])} {...props} />;
}

function BindingSettings({ owner, promptedOwners, openWhenRequired = false, onBound, onUnbound }: Props) {
  const { origin, userId } = owner;
  const { colors } = useMobileTheme();
  const [bound, setBound] = useState<boolean>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [signingIn, setSigningIn] = useState(false);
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
      setSigningIn(true);
    };
    open();
    const listener = AppState.addEventListener('change', open);
    return () => listener.remove();
  }, [openWhenRequired, bound, error, owner, promptedOwners]);

  async function bind(source: 'file' | 'paste' | { token: string }) {
    if (typeof source === 'object') await saveQuestionBankLogin(owner, source.token);
    else if (source === 'paste') {
      const config = await getStringAsync();
      if (!active.current) return;
      await importQuestionBankConfig(owner, config);
    } else if (!await importQuestionBankBinding(owner)) return;
    if (!active.current) return;
    promptedOwners.delete(owner);
    setBound(true);
    onBound?.();
  }

  function signIn() {
    if (inFlight.current) return;
    setError('');
    setSigningIn(true);
  }

  if (bound === undefined) return <ActivityIndicator accessibilityLabel="正在读取题库绑定" color={colors.muted} />;
  return <View style={styles.stack}>
    <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>移动云盘题库</Text>
    <Text style={[styles.description, { color: colors.muted }]}>
      {bound ? '当前题框由移动云盘查询。' : '用手机号和短信验证码登录移动云盘，登录后继续查当前题目。'}
    </Text>
    {error ? <Text accessibilityLiveRegion="polite" style={[styles.description, { color: colors.danger }]}>{error}</Text> : null}
    <View style={styles.actions}>
      {!bound && <TextButton label="登录移动云盘" colors={colors} primary disabled={working} onPress={signIn} />}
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
    {signingIn ? <QuestionBankLogin onCancel={() => setSigningIn(false)} onToken={(token) => {
      setSigningIn(false);
      void perform(() => bind({ token }), '无法保存移动云盘登录，请重试。');
    }} /> : null}
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 8 },
  title: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  description: { fontSize: 14, lineHeight: 21 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
});
