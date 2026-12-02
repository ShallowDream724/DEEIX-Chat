import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, type TextInputProps } from "react-native";
import { Panel, TextButton } from "../../chat/ui/controls";
import { readData } from "../../session/host";
import type { MobileSession } from "../../session/types";
import { useMobileTheme } from "../../theme/mobile-theme";

export type Page<T> = { results?: T[]; total?: number };
type CollectionItem = { fileID?: string; publicID?: string; id?: string | number; scope?: string };
const listTimeoutMs = 20_000;

export function resourceRequest<T>(session: MobileSession, path: string, signal?: AbortSignal, method = "GET", body?: object | FormData) {
  return session.request("/api/v1" + path, {
    signal,
    method,
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  }).then(readData<T>);
}

export function resourceQuery(params: Record<string, string | number | undefined>) {
  const url = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") url.set(key, String(value));
  }
  const search = url.toString();
  return search ? "?" + search : "";
}

function mergeRows<T extends CollectionItem>(previous: T[], next: T[]) {
  const rows = new Map<string, T>();
  for (const item of [...previous, ...next]) rows.set(`${item.scope ?? ""}/${item.fileID ?? item.publicID ?? item.id}`, item);
  return [...rows.values()];
}

export function useCollection<T extends CollectionItem, P extends Page<T> = Page<T>>(load: (page: number, signal: AbortSignal) => Promise<P>) {
  const pending = useRef<AbortController | null>(null);
  const attemptedPage = useRef(1);
  const [view, setView] = useState<{ rows: T[]; page: number; count: number; hasMore: boolean; data?: P }>({
    rows: [], page: 0, count: 0, hasMore: false,
  });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const read = useCallback((page: number, clear = false) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    attemptedPage.current = page;
    if (clear) setView({ rows: [], page: 0, count: 0, hasMore: false });
    setBusy(true);
    setError("");
    const timeout = setTimeout(() => {
      if (pending.current !== controller) return;
      pending.current = null;
      controller.abort();
      setBusy(false);
      setError("读取超时，请检查网络后重试。");
    }, listTimeoutMs);
    void load(page, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setView((old) => {
          const entries = data.results ?? [];
          const count = (page > 1 ? old.count : 0) + entries.length;
          return { rows: mergeRows(page > 1 ? old.rows : [], entries), count, page, data,
            hasMore: entries.length > 0 && count < (data.total ?? 0) };
        });
      },
      (reason: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(reason));
      },
    ).finally(() => {
      clearTimeout(timeout);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    });
  }, [load]);
  useEffect(() => {
    read(1, true);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [read]);
  return { ...view, busy, error, retry: () => read(attemptedPage.current), reload: () => read(1),
    more: () => { if (!pending.current && view.hasMore) read(view.page + 1); } };
}

function errorMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : "请稍后重试。";
}

export function useResourceAction() {
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => pending.current?.abort(), []);

  async function run(action: (signal: AbortSignal) => Promise<unknown>) {
    if (pending.current) return false;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      await action(controller.signal);
      return !controller.signal.aborted;
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason));
      return false;
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { run, busy, error, clearError: () => setError("") };
}

export function ResourceContent({ children }: { children: ReactNode }) {
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
    <View style={styles.content}>{children}</View>
  </ScrollView>;
}

export function ResourceToolbar({ children }: { children: ReactNode }) {
  return <View style={styles.toolbar}>{children}</View>;
}

export function ResourceButton(props: Omit<React.ComponentProps<typeof TextButton>, "colors">) {
  const { colors } = useMobileTheme();
  return <TextButton {...props} colors={colors} />;
}

export function ResourceText({ children, muted, error }: { children: ReactNode; muted?: boolean; error?: boolean }) {
  const { colors } = useMobileTheme();
  return <Text selectable accessibilityRole={error ? "alert" : undefined}
    style={[styles.detail, { color: error ? colors.danger : muted ? colors.muted : colors.foreground }]}>{children}</Text>;
}

export function ResourceRow({ title, detail, onPress, children }: { title: string; detail?: string; onPress?: () => void; children?: ReactNode }) {
  const { colors } = useMobileTheme();
  return <View style={[styles.row, { borderBottomColor: colors.border }]}>
    <Pressable accessibilityRole={onPress ? "button" : undefined} disabled={!onPress} onPress={onPress}
      style={({ pressed }) => [styles.rowBody, { backgroundColor: pressed ? colors.bubble : "transparent" }]}>
      <Text style={[styles.rowTitle, { color: colors.foreground }]}>{title}</Text>
      {detail ? <Text numberOfLines={2} style={[styles.detail, { color: colors.muted }]}>{detail}</Text> : null}
    </Pressable>
    {children}
  </View>;
}

export function ResourceInput({ label, ...props }: TextInputProps & { label?: string }) {
  const { colors } = useMobileTheme();
  return <View style={styles.field}>
    {label ? <Text style={[styles.detail, { color: colors.muted }]}>{label}</Text> : null}
    <TextInput {...props} accessibilityLabel={props.accessibilityLabel ?? label ?? props.placeholder}
      placeholderTextColor={colors.subtle}
      style={[styles.input, props.multiline ? styles.multiline : undefined, { color: colors.foreground, borderColor: colors.border }]} />
  </View>;
}

export function ResourceSwitch({ label, value, onChange, disabled }: { label: string; value: boolean; onChange: (next: boolean) => void; disabled?: boolean }) {
  const { colors } = useMobileTheme();
  return <View style={styles.toggle}>
    <Text style={{ color: colors.foreground, flex: 1 }}>{label}</Text>
    <Switch accessibilityLabel={label} value={value} disabled={disabled} onValueChange={onChange} trackColor={{ true: colors.accent, false: colors.border }} />
  </View>;
}

export function ResourcePanel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { colors } = useMobileTheme();
  return <Panel title={title} onClose={onClose} colors={colors}><View style={styles.panel}>{children}</View></Panel>;
}

export function CollectionState({ busy, error, empty, emptyLabel, retry, hasMore, loadMore }: {
  busy: boolean; error: string; empty: boolean; emptyLabel: string; retry: () => void; hasMore?: boolean; loadMore?: () => void;
}) {
  const { colors } = useMobileTheme();
  if (busy) return <ActivityIndicator accessibilityLabel="正在加载" color={colors.accent} style={styles.activity} />;
  if (error) return <><ResourceText error>{error}</ResourceText><ResourceButton label="重试" onPress={retry} /></>;
  if (empty) return <ResourceText muted>{emptyLabel}</ResourceText>;
  if (hasMore && loadMore) return <ResourceButton label="加载更多" onPress={loadMore} />;
  return null;
}

export function sizeLabel(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const level = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** level).toFixed(level ? 1 : 0)} ${units[level]}`;
}

const styles = StyleSheet.create({
  scroll: { alignItems: "center", padding: 16 },
  content: { width: "100%", maxWidth: 760, gap: 10 },
  toolbar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 },
  detail: { fontSize: 13, lineHeight: 19 },
  row: { borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center", gap: 3, minHeight: 49 },
  rowBody: { flex: 1, paddingVertical: 10, paddingHorizontal: 6, minWidth: 0, borderRadius: 6 },
  rowTitle: { fontSize: 15, fontWeight: "500" },
  field: { gap: 4 },
  input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, minHeight: 42, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14 },
  multiline: { minHeight: 96, textAlignVertical: "top" },
  toggle: { flexDirection: "row", alignItems: "center", minHeight: 44, gap: 10 },
  panel: { padding: 5, gap: 8 },
  activity: { padding: 12 },
});
