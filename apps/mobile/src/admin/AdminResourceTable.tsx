import { Check, ChevronDown, ChevronRight, Ellipsis, Minus, Pencil, ShieldCheck, ShieldX, Trash2 } from 'lucide-react-native';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSettingsText } from '../settings/controls';
import { AccountAvatar } from '../settings/ProfileAvatar';
import { colorOpacity } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminAction, AdminPopoverAction } from './AdminPageControls';
import { cellText, tableColumns, type AdminTableColumn } from './admin-table-columns';
import type { AdminRow, Resource } from './admin-types';

type TableSelection = {
  all: boolean;
  some: boolean;
  enabled: (row: AdminRow) => boolean;
  row: (row: AdminRow) => boolean;
  toggleRow: (row: AdminRow) => void;
  toggleAll: () => void;
};

type TableProps = {
  resource: Resource;
  rows: readonly AdminRow[];
  locale: string;
  origin: string;
  selection?: TableSelection;
  titleFor: (row: AdminRow) => string;
  onOpen: (row: AdminRow) => void;
  onEdit?: (row: AdminRow) => void;
  onRemove?: (row: AdminRow) => void;
  sources?: { open: string | undefined; toggle: (row: AdminRow) => void; render: (row: AdminRow) => ReactNode };
  canEdit?: (row: AdminRow) => boolean;
  menu?: (row: AdminRow, close: () => void) => ReactNode;
  onChange?: (row: AdminRow, column: string, checked: boolean) => void;
  customCell?: (row: AdminRow, column: string) => ReactNode;
  inlineFields?: readonly string[];
  hiddenColumns?: readonly string[];
  busy?: boolean;
  loading?: boolean;
};

const directRemove = new Set(['/admin/permission-groups', '/admin/announcements']);
const plainActions = new Set(['/admin/call-logs', '/admin/audit-logs', '/admin/error-logs', '/admin/redemptions',
  '/admin/conversation-events', '/admin/user-auth-events', '/admin/payment-orders', '/admin/content-moderation/events', '/admin/content-moderation/stats']);
const virtualViewport = 520;
const overscan = 8;

export function AdminResourceTable({
  resource, rows, locale, origin, selection, titleFor, onOpen, onEdit, onRemove, sources, canEdit, menu, onChange, customCell, inlineFields, hiddenColumns, busy, loading,
}: TableProps) {
  const t = useSettingsText();
  const { colors, controlAccent, mutedSurface, primaryForeground, input } = useMobileTheme();
  const [width, setWidth] = useState(0);
  const [pressedRow, setPressedRow] = useState<AdminRow>();
  const [expandedSize, setExpandedSize] = useState<{ key: string; height: number }>();
  const [scrollTop, setScrollTop] = useState(0);
  const headerScroll = useRef<ScrollView>(null);
  const columns = tableColumns(resource).filter((column) => !hiddenColumns?.includes(column.key));
  const dataWidth = columns.reduce((sum, column) => sum + column.width, 0);
  const checkWidth = selection ? 44 : 0;
  const actionWidth = plainActions.has(resource.path) || resource.layout === 'mcp-pricing' ? 0 : onEdit ? 56 : 48;
  const hasOverflow = dataWidth + checkWidth + actionWidth > width;
  const fixed = hasOverflow && columns[0]?.fixed && width - checkWidth - actionWidth - columns[0].width >= 76 ? columns[0] : undefined;
  const scrollColumns = fixed ? columns.slice(1) : columns;
  const leftover = width - dataWidth - checkWidth - actionWidth - 2;
  const lineHeight = columns.some((column) => column.detail) ? 48 : 36;
  const rowKey = (row: AdminRow, index: number) => `${row[resource.key ?? 'id'] ?? titleFor(row)}:${index}`;
  const expandedAt = sources?.open === undefined ? -1 : rows.findIndex((row) => String(row[resource.key ?? 'id']) === sources.open);
  const expandedHeight = expandedAt < 0 ? 0
    : expandedSize && expandedSize.key === sources?.open ? expandedSize.height : 180;
  const virtual = rows.length > 50;
  useEffect(() => { if (!virtual) setScrollTop(0); }, [virtual]);
  const expandedTop = (expandedAt + 1) * lineHeight;
  const scrollToLogicalY = (y: number) => expandedHeight > 0 && y > expandedTop ? Math.max(expandedTop, y - expandedHeight) : y;
  const first = virtual ? Math.min(Math.max(0, Math.floor(scrollToLogicalY(scrollTop) / lineHeight) - overscan), rows.length - 1) : 0;
  const end = virtual ? Math.min(rows.length, Math.ceil(scrollToLogicalY(scrollTop + virtualViewport) / lineHeight) + overscan) : rows.length;
  const offsetAt = (index: number) => index * lineHeight + (expandedAt >= 0 && index > expandedAt ? expandedHeight : 0);
  const tableHeight = offsetAt(rows.length);
  const border = colorOpacity(colors.border, .6);
  const headerBackground = colorOpacity(mutedSurface, .6);

  function background(row: AdminRow) {
    if (selection?.row(row)) return controlAccent;
    if (pressedRow === row) return colorOpacity(mutedSurface, .62);
    return 'transparent';
  }

  function renderRows(render: (row: AdminRow) => ReactNode) {
    return <>
      {first > 0 && <View style={{ height: offsetAt(first) }} />}
      {rows.slice(first, end).map((row, at) => {
        const index = at + first;
        return <Fragment key={rowKey(row, index)}>
          <View style={[styles.row, { height: lineHeight, backgroundColor: background(row), borderColor: border },
            index === rows.length - 1 && expandedAt !== index && styles.noBorder]}>{render(row)}</View>
          {expandedAt === index && <View style={{ height: expandedHeight }} />}
        </Fragment>;
      })}
      {end < rows.length && <View style={{ height: tableHeight - offsetAt(end) }} />}
    </>;
  }

  function renderData(row: AdminRow, items: readonly AdminTableColumn[]) {
    return items.map((column, index) => {
      const value = cellText(column, row, t, locale);
      const detail = column.detail?.(row, t, locale);
      const cellWidth = column.width + (index === items.length - 1 && items === scrollColumns ? Math.max(0, leftover) : 0);
      const checked = row[column.key] === true || row[column.key] === 'active';
      const action = column.kind === 'switch' && onChange && inlineFields?.includes(column.key) && (canEdit?.(row) ?? true)
        ? () => onChange(row, column.key, !checked) : undefined;
      const inaccessible = column.key === 'twoFactorEnabled' && column.kind === 'switch';
      const dimmed = row.status === 'inactive' || row.status === 'disabled' || row.status === 'suspended' || row.enabled === false;
      const muted = !column.emphasis || dimmed;
      const cellStyle = [styles.cell, { width: cellWidth },
        column.align === 'center' && styles.center, column.align === 'right' && styles.right];
      const Shield = checked ? ShieldCheck : ShieldX;
      const custom = customCell?.(row, column.key);
      if (custom !== undefined && custom !== null) return <View key={column.key} style={cellStyle}>{custom}</View>;
      const showSources = sources && column.key === 'platformModelName';
      const expanded = showSources && String(row[resource.key ?? 'id']) === sources.open;
      const Chevron = expanded ? ChevronDown : ChevronRight;
      const content = inaccessible ? <Shield size={15} strokeWidth={1.6} color={checked ? colors.foreground : colors.subtle} />
        : column.kind === 'switch' ? <View style={[styles.switch, { backgroundColor: checked ? colors.accent : input }]}>
          <View style={[styles.thumb, { backgroundColor: checked ? primaryForeground : colors.background }, checked && styles.activeThumb]} />
        </View> : <View style={column.kind === 'avatar' || showSources ? styles.person : styles.data}>
          {showSources && <Chevron size={15} color={colors.subtle} strokeWidth={1.5} />}
          {column.kind === 'avatar' && <AccountAvatar origin={origin} size={26} rounded user={column.key === 'ownerLabel' ? {
            publicID: String(row.ownerPublicID || ''), username: String(row.ownerUsername || ''),
            displayName: String(row.ownerDisplayName || row.ownerLabel || ''), avatarURL: String(row.ownerAvatarURL || ''),
          } : {
            publicID: String(row.publicID || ''), username: String(row.username || ''), displayName: String(row.displayName || ''),
            avatarURL: String(row.avatarURL || ''),
          }} />}
          <View style={styles.cellText}>
            <Text numberOfLines={1} style={[styles.text, { color: muted ? colors.subtle : colors.foreground },
              column.emphasis && styles.emphasis,
              column.kind === 'badge' && { backgroundColor: mutedSurface, borderRadius: 4, paddingHorizontal: 6, alignSelf: 'flex-start' }]}>{value}</Text>
            {detail != null && detail !== '' && <Text numberOfLines={1} style={[styles.small, { color: colors.subtle }]}>{detail}</Text>}
          </View>
        </View>;
      return <Pressable key={column.key} onPress={action || (showSources ? () => sources.toggle(row) : () => onOpen(row))}
        accessibilityRole={action ? 'switch' : 'button'} accessibilityState={action ? { checked, disabled: busy } : showSources ? { expanded: Boolean(expanded) } : undefined}
        accessibilityLabel={`${t(...column.title)} · ${inaccessible ? checked ? t('已启用', 'Enabled') : t('未启用', 'Disabled') : value}`}
        disabled={Boolean(action && busy)} style={cellStyle}
        onPressIn={() => setPressedRow(row)} onPressOut={() => setPressedRow(undefined)}>{content}</Pressable>;
    });
  }

  function header(items: readonly AdminTableColumn[]) {
    return <View style={[styles.header, { backgroundColor: headerBackground, borderColor: border }]}>
      {items.map((column, index) => <View key={column.key} style={[styles.cell,
        { width: column.width + (index === items.length - 1 && items === scrollColumns ? Math.max(0, leftover) : 0) },
        column.align === 'center' && styles.center, column.align === 'right' && styles.right]}>
        <Text accessibilityRole="header" numberOfLines={1} style={[styles.small, styles.emphasis, { color: colors.subtle }]}>{t(...column.title)}</Text>
      </View>)}
    </View>;
  }

  function bands(mode: 'header' | 'body' | 'all') {
    const heads = mode !== 'body';
    const body = mode !== 'header';
    return <View style={styles.bands}>
      {selection && <View style={{ width: checkWidth }}>
        {heads && <View style={[styles.header, styles.centerHeader, { backgroundColor: headerBackground, borderColor: border }]}>
          <Checkbox label={t('选择本页所有记录', 'Select all rows on this page')} selected={selection.all} mixed={selection.some} onPress={selection.toggleAll} />
        </View>}
        {body && renderRows((row) => <View style={[styles.checkCell, { width: checkWidth }]}>
          <Checkbox label={titleFor(row)} selected={selection.row(row)} disabled={!selection.enabled(row)} onPress={() => selection.toggleRow(row)} />
        </View>)}
      </View>}
      {fixed && <View style={{ width: fixed.width }}>
        {heads && header([fixed])}
        {body && renderRows((row) => renderData(row, [fixed]))}
      </View>}
      <ScrollView horizontal nestedScrollEnabled keyboardShouldPersistTaps="handled" style={styles.scroll}
        ref={mode === 'header' ? headerScroll : undefined} scrollEnabled={mode !== 'header'}
        showsHorizontalScrollIndicator={body && hasOverflow}
        onScroll={mode === 'body' ? (event) => headerScroll.current?.scrollTo({ x: event.nativeEvent.contentOffset.x, animated: false }) : undefined}
        scrollEventThrottle={16}>
        <View>
          {heads && header(scrollColumns)}
          {body && renderRows((row) => renderData(row, scrollColumns))}
        </View>
      </ScrollView>
      {actionWidth > 0 && <View style={{ width: actionWidth }}>
        {heads && <View style={[styles.header, { backgroundColor: headerBackground, borderColor: border }]} />}
        {body && renderRows((row) => <View style={styles.actions}>
          {onEdit && <AdminAction label={t('编辑', 'Edit')} icon={Pencil} iconOnly disabled={busy || canEdit?.(row) === false}
            onPress={() => onEdit(row)} />}
          {onRemove && directRemove.has(resource.path)
            ? <AdminAction label={t('删除', 'Delete')} icon={Trash2} iconOnly danger disabled={busy || row.isDefault === true} onPress={() => onRemove(row)} />
            : menu ? <AdminPopoverAction label={t('更多操作', 'More actions')} icon={Ellipsis} iconOnly minWidth={180}>
              {(close) => menu(row, close)}
            </AdminPopoverAction> : <AdminAction label={t('更多操作', 'More actions')} icon={Ellipsis} iconOnly onPress={() => onOpen(row)} />}
        </View>)}
      </View>}
    </View>;
  }

  function expandedRow() {
    if (expandedAt < 0 || sources?.open === undefined) return null;
    return <View key={sources.open} style={[styles.expanded,
      { top: (virtual ? 0 : 32) + expandedAt * lineHeight + lineHeight, borderColor: border,
        backgroundColor: colorOpacity(mutedSurface, .38) }]}
      onLayout={(event) => {
        const height = Math.ceil(event.nativeEvent.layout.height);
        const key = sources.open!;
        setExpandedSize((previous) => previous?.height === height && previous.key === key ? previous : { key, height });
      }}>
      {sources.render(rows[expandedAt])}
    </View>;
  }

  return <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={[styles.table, { borderColor: border, backgroundColor: colors.background }]}>
    {!rows.length ? <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} nestedScrollEnabled>{header(columns)}</ScrollView>
      {loading ? Array.from({ length: 5 }, (_, row) => <View key={row} style={[styles.skeletonRow, { height: lineHeight, borderColor: border }]}>
        {columns.slice(0, width > 700 ? 6 : 3).map((column, index) => <View key={column.key}
          style={{ flex: index === 0 ? 1.4 : 1, height: 8, borderRadius: 3, backgroundColor: mutedSurface }} />)}
      </View>) : <View style={styles.empty}><Text style={[styles.text, { color: colors.subtle }]}>{t('暂无记录。', 'No records.')}</Text></View>}
    </> : virtual ? <>
      {bands('header')}
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ height: Math.min(virtualViewport, tableHeight) }}
        onScroll={(event) => setScrollTop(Math.max(0, Math.floor(event.nativeEvent.contentOffset.y / lineHeight) * lineHeight))}
        scrollEventThrottle={32}>
        <View>{bands('body')}{expandedRow()}</View>
      </ScrollView>
    </> : <>{bands('all')}{expandedRow()}</>}
  </View>;
}

function Checkbox({ label, selected, mixed, disabled, onPress }: {
  label: string; selected: boolean; mixed?: boolean; disabled?: boolean; onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const partial = !selected && mixed;
  const marked = selected || partial;
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} disabled={disabled}
    accessibilityState={{ checked: partial ? 'mixed' : selected, disabled }} hitSlop={6}
    onPress={onPress} style={[styles.checkbox, { borderColor: marked ? colors.foreground : colors.border,
      backgroundColor: marked ? colors.foreground : colors.background, opacity: disabled ? .35 : 1 }]}>
    {partial ? <Minus size={11} color={colors.background} /> : selected ? <Check size={11} color={colors.background} /> : null}
  </Pressable>;
}

const styles = StyleSheet.create({
  table: { borderWidth: 1, borderRadius: 8, overflow: 'hidden', minWidth: 0 },
  bands: { flexDirection: 'row' },
  scroll: { flex: 1, minWidth: 0 },
  header: { flexDirection: 'row', height: 32, borderBottomWidth: StyleSheet.hairlineWidth },
  centerHeader: { alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  noBorder: { borderBottomWidth: 0 },
  expanded: { position: 'absolute', left: 0, right: 0, padding: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { justifyContent: 'center', paddingHorizontal: 12, minWidth: 0 },
  data: { minWidth: 0 },
  person: { flexDirection: 'row', alignItems: 'center', minWidth: 0, gap: 8 },
  cellText: { flexShrink: 1, minWidth: 0, gap: 1 },
  center: { alignItems: 'center' },
  right: { alignItems: 'flex-end' },
  text: { fontSize: 12, lineHeight: 18, fontVariant: ['tabular-nums'] },
  emphasis: { fontWeight: '500' },
  small: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'] },
  checkCell: { alignItems: 'center', justifyContent: 'center' },
  checkbox: { width: 15, height: 15, borderRadius: 4, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  actions: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', flexDirection: 'row' },
  empty: { minHeight: 96, alignItems: 'center', justifyContent: 'center' },
  skeletonRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 16, borderTopWidth: StyleSheet.hairlineWidth },
  switch: { width: 27, height: 15, borderRadius: 8, padding: 2, flexDirection: 'row', alignItems: 'center' },
  thumb: { width: 11, height: 11, borderRadius: 6 },
  activeThumb: { marginStart: 'auto' },
});
