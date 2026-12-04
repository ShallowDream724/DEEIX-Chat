import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, type ScrollViewProps } from 'react-native';
import { useMobileTheme } from '../theme/mobile-theme';

type Refresh = () => Promise<void>;
type RegisterRefresh = (refresh: Refresh) => () => void;
const AdminRefreshContext = createContext<RegisterRefresh | undefined>(undefined);

export function useAdminRefresh(refresh: Refresh, enabled = true) {
  const register = useContext(AdminRefreshContext);
  useEffect(() => enabled ? register?.(refresh) : undefined, [enabled, refresh, register]);
}

export function AdminRefreshScrollView({ children, ...props }: ScrollViewProps) {
  const { colors } = useMobileTheme();
  const callbacks = useRef(new Set<Refresh>());
  const loading = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshable, setRefreshable] = useState(false);
  const register = useCallback<RegisterRefresh>((callback) => {
    callbacks.current.add(callback);
    setRefreshable(true);
    return () => {
      callbacks.current.delete(callback);
      if (!callbacks.current.size) setRefreshable(false);
    };
  }, []);

  const onRefresh = async () => {
    if (loading.current || !callbacks.current.size) return;
    loading.current = true;
    setRefreshing(true);
    try {
      await Promise.allSettled([...callbacks.current].map((callback) => callback()));
    } finally {
      loading.current = false;
      setRefreshing(false);
    }
  };

  // Keep the RefreshControl mounted and toggle `enabled`: on Android adding or removing it wraps the
  // ScrollView in a different native parent, which remounts the tables that register here and loops.
  return <AdminRefreshContext.Provider value={register}>
    <ScrollView {...props} alwaysBounceVertical={refreshable} refreshControl={
      <RefreshControl enabled={refreshable} refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent}
        colors={[colors.accent]} progressBackgroundColor={colors.surface} />}>{children}</ScrollView>
  </AdminRefreshContext.Provider>;
}
