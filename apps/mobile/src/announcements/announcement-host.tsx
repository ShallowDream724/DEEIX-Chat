import type { AnnouncementResponse } from '@deeix/api-contract';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState, Platform, ToastAndroid } from 'react-native';
import { isAnnouncementRead } from '../../../web/features/announcements/model/announcement-order';
import { readData } from '../session/host';
import { recordClosedAnnouncements, recordDismissedAnnouncements, refreshSessionAnnouncements } from '../session/session-data';
import type { MobileLocale, MobileSession } from '../session/types';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { AnnouncementPanel, type AnnouncementQueue } from './announcement-panel';

type DialogMode = 'auto' | 'manual';
type Dialog = { mode: DialogMode; queue: AnnouncementQueue };
type StateAction = 'close' | 'dismiss-today';

const OpenAnnouncements = createContext(() => {});

export function useOpenAnnouncements() {
  return useContext(OpenAnnouncements);
}

export function AnnouncementHost({ session, children }: { session: MobileSession; children: ReactNode }) {
  const enabled = useMobileCapabilities(session).announcements && !session.user.initialSecurityRequired;
  const sessionID = session.sessionID;
  const locale: MobileLocale = /^zh(?:[-_]|$)/i.test(session.user.locale ?? '') ? 'zh-CN' : 'en-US';
  const [dialog, setDialog] = useState<Dialog>();
  const mode = useRef<DialogMode | undefined>(undefined);
  const loadID = useRef(0);
  const pendingWrites = useRef(new Set<Promise<AnnouncementResponse[]>>());

  useEffect(() => {
    if (!enabled) {
      mode.current = undefined;
      setDialog(undefined);
      return;
    }
    let state = AppState.currentState;
    const check = async () => {
      if (mode.current) return;
      const id = ++loadID.current;
      const isCurrent = () => loadID.current === id && session.sessionID === sessionID
        && (state === 'active' || state === null);
      await Promise.all(pendingWrites.current);
      if (!isCurrent()) return;
      try {
        const items = (await refreshSessionAnnouncements(session, false)).filter((item) => !isAnnouncementRead(item));
        if (!isCurrent() || !items.length) return;
        mode.current = 'auto';
        setDialog({ mode: 'auto', queue: { status: 'ready', items } });
      } catch {
        // The manual entry can retry a failed background fetch.
      }
    };
    if (state === 'active' || state === null) void check();
    const listener = AppState.addEventListener('change', (next) => {
      const previous = state;
      state = next;
      if (next === 'active' && previous !== 'active') void check();
    });
    return () => {
      ++loadID.current;
      listener.remove();
    };
  }, [enabled, session, sessionID]);

  const openManual = useCallback(() => {
    if (!enabled) return;
    const id = ++loadID.current;
    mode.current = 'manual';
    setDialog({ mode: 'manual', queue: { status: 'loading' } });
    void Promise.all(pendingWrites.current)
      .then(() => loadID.current === id ? refreshSessionAnnouncements(session, true) : undefined)
      .then((items) => {
        if (items && loadID.current === id) setDialog({ mode: 'manual', queue: { status: 'ready', items } });
      })
      .catch(() => {
        if (loadID.current === id) setDialog({ mode: 'manual', queue: { status: 'error' } });
      });
  }, [enabled, session]);

  const save = useCallback((items: AnnouncementResponse[], action: StateAction) => {
    const result = Promise.allSettled(items.map(async ({ id, updatedAt }) => readData(await session.request(
      `/api/v1/announcements/${encodeURIComponent(String(id))}/${action}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ updatedAt }) },
    )))).then((outcomes) => {
      if (session.sessionID !== sessionID) return [];
      const saved = items.filter((_, index) => outcomes[index].status === 'fulfilled');
      if (action === 'close') recordClosedAnnouncements(session, saved);
      else recordDismissedAnnouncements(session, saved);
      if (saved.length !== items.length) {
        const message = locale === 'zh-CN' ? '公告状态保存失败' : 'Unable to save announcement status';
        if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.SHORT);
        else Alert.alert(message);
      }
      return saved;
    });
    pendingWrites.current.add(result);
    void result.then(() => pendingWrites.current.delete(result));
    return result;
  }, [locale, session, sessionID]);

  const markRead = useCallback((items: AnnouncementResponse[]) => save(items, 'close'), [save]);

  const close = (unread: AnnouncementResponse[]) => {
    const wasAuto = mode.current === 'auto';
    mode.current = undefined;
    ++loadID.current;
    setDialog(undefined);
    if (wasAuto && unread.length) void save(unread, 'dismiss-today');
  };

  return <OpenAnnouncements.Provider value={openManual}>
    {children}
    {enabled && dialog && <AnnouncementPanel key={dialog.mode} session={session} locale={locale}
      queue={dialog.queue} onRetry={openManual} onRead={markRead} onClose={close} />}
  </OpenAnnouncements.Provider>;
}
