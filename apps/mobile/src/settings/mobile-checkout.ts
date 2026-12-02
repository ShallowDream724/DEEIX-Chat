import type { CheckoutDataResponse, CheckoutResponse, CreateCheckoutRequest } from '@deeix/api-contract';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as Browser from 'expo-web-browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { ServiceError, type SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { httpOrigin } from '../workspace/workspaceRoutes';
import { settingRequest } from './api';
import { useSettingAction, useSettingsText } from './controls';

type CheckoutAttempt = { id: string; request: CreateCheckoutRequest };
const checkoutPath = '/billing/payments/mobile-checkout/';
const persistOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export function checkoutReturnAttempt(url: string) {
  return /^com\.deeix\.chat:\/billing\/return\?attempt=([0-9a-f]{32})$/.exec(url)?.[1];
}

async function checkoutKey(session: SessionHost) {
  const account = JSON.stringify([session.origin, session.user.id]);
  return 'deeix.mobile.checkout.' + await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, account);
}

export async function loadCheckoutAttempt(session: SessionHost) {
  const raw = await SecureStore.getItemAsync(await checkoutKey(session), persistOptions);
  if (!raw) return undefined;
  const attempt = JSON.parse(raw) as CheckoutAttempt;
  if (!/^[0-9a-f]{32}$/.test(attempt.id) || !attempt.request) throw new Error('Invalid stored checkout');
  return attempt;
}

function isFinal(checkout?: CheckoutResponse) {
  return checkout?.status === 'paid' || checkout?.status === 'expired' || checkout?.status === 'failed';
}

export function useMobileCheckout(session: SessionHost, onPaid: () => void) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const action = useSettingAction();
  const [attempt, setAttempt] = useState<CheckoutAttempt>();
  const [checkout, setCheckout] = useState<CheckoutResponse>();
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [missing, setMissing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState(false);
  const state = useRef<{ attempt?: CheckoutAttempt; checkout?: CheckoutResponse; missing?: boolean }>({});
  const active = useRef(false);
  const generation = useRef(0);
  const paid = useRef(onPaid);
  paid.current = onPaid;
  const sessionID = session.sessionID;
  const current = useCallback(() => active.current && session.sessionID === sessionID, [session, sessionID]);

  const publish = useCallback((id: string, next: CheckoutResponse) => {
    if (!current() || state.current.attempt?.id !== id || state.current.checkout?.status === 'paid') return;
    state.current = { ...state.current, checkout: next, missing: false };
    setCheckout(next);
    setMissing(false);
    if (next.status === 'paid') paid.current();
  }, [current]);

  const refresh = useCallback(async () => {
    const id = state.current.attempt?.id;
    if (!id || !current() || state.current.checkout?.status === 'paid') return;
    const revision = ++generation.current;
    const stillCurrent = () => current() && generation.current === revision && state.current.attempt?.id === id;
    setChecking(true);
    setCheckError(false);
    try {
      const result = await settingRequest<CheckoutDataResponse>(session, checkoutPath + id);
      if (stillCurrent()) publish(id, result.checkout);
    } catch (error) {
      if (!stillCurrent()) return;
      if (error instanceof ServiceError && error.status === 404 && error.errorCode === 'payment.order_not_found' && !state.current.checkout) {
        state.current.missing = true;
        setMissing(true);
      } else {
        setCheckError(true);
      }
    } finally {
      if (stillCurrent()) setChecking(false);
    }
  }, [current, publish, session]);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const saved = await loadCheckoutAttempt(session);
      if (!current()) return;
      state.current = { attempt: saved };
      setAttempt(saved);
      setLoaded(true);
      void refresh();
    } catch {
      if (current()) setLoadError(true);
    }
  }, [current, refresh, session]);

  useEffect(() => {
    active.current = true;
    void load();
    const appState = AppState.addEventListener('change', (value) => {
      if (value === 'active') void refresh();
    });
    const linking = Linking.addEventListener('url', ({ url }) => {
      const id = checkoutReturnAttempt(url);
      if (!id || state.current.attempt?.id !== id) return;
      if (Platform.OS === 'ios') void Browser.dismissBrowser().catch(() => {});
      void refresh();
    });
    return () => {
      active.current = false;
      generation.current++;
      appState.remove();
      linking.remove();
    };
  }, [load, refresh]);

  const open = async (pending: CheckoutAttempt) => {
    if (!current()) return;
    let next: CheckoutResponse;
    try {
      ({ checkout: next } = await settingRequest<CheckoutDataResponse>(session, checkoutPath + pending.id, 'POST', pending.request));
    } catch (error) {
      if (error instanceof ServiceError && error.status === 404 && error.errorCode !== 'payment.order_not_found') {
        throw new Error(t('此服务尚未支持 App 内付款。', 'This server does not support in-app payments yet.'));
      }
      throw error;
    }
    if (!current() || state.current.attempt?.id !== pending.id) return;
    generation.current++;
    setChecking(false);
    setCheckError(false);
    publish(pending.id, next);
    if (isFinal(state.current.checkout)) return;
    if (!next.checkoutURL || !httpOrigin(next.checkoutURL)?.startsWith('https://')) {
      throw new Error(t('暂时无法打开收银台，请重试。', 'The checkout is temporarily unavailable. Try again.'));
    }
    const result = await Browser.openBrowserAsync(next.checkoutURL, {
      createTask: false,
      toolbarColor: colors.surface,
      controlsColor: colors.accent,
      dismissButtonStyle: 'close',
      showTitle: true,
    });
    if (result.type === 'locked') throw new Error(t('请关闭已打开的浏览器页面后重试。', 'Close the open browser and try again.'));
    if (result.type !== 'opened') void refresh();
  };

  const start = (request: CreateCheckoutRequest, reserved: () => void) => action.run(async () => {
    if (!loaded || !current() || (state.current.attempt && !isFinal(state.current.checkout))) return;
    const id = Array.from(Crypto.getRandomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const pending = { id, request };
    await SecureStore.setItemAsync(await checkoutKey(session), JSON.stringify(pending), persistOptions);
    if (!current()) return;
    generation.current++;
    state.current = { attempt: pending };
    setAttempt(pending);
    setCheckout(undefined);
    setCheckError(false);
    setMissing(false);
    reserved();
    try {
      await open(pending);
    } catch (error) {
      void refresh();
      throw error;
    }
  });

  const resume = () => action.run(async () => {
    const pending = state.current.attempt;
    if (!pending || isFinal(state.current.checkout)) return;
    try {
      await open(pending);
    } catch (error) {
      void refresh();
      throw error;
    }
  });

  const discardMissing = () => action.run(async () => {
    if (!state.current.missing || !current()) return;
    await SecureStore.deleteItemAsync(await checkoutKey(session), persistOptions);
    if (!current()) return;
    generation.current++;
    state.current = {};
    setAttempt(undefined);
    setChecking(false);
    setCheckError(false);
    setMissing(false);
  });

  const awaitingSettlement = checkout?.status === 'pending' && !checkout.checkoutURL && !!checkout.expiredAt && Date.parse(checkout.expiredAt) <= Date.now();
  return { attempt, checkout, loaded, loadError, missing, checking, checkError, action, load, refresh, start, resume, discardMissing,
    canStart: loaded && (!attempt || isFinal(checkout)), canResume: !!attempt && !isFinal(checkout) && !awaitingSettlement };
}
